import type { Message, TelegramClient } from '@mtcute/web';

import { MAX_FOLDER_MANIFEST_SIZE, MAX_MANIFEST_SIZE } from '@/domain/constants';
import { assertNotAborted, BackupError } from '@/domain/errors';
import type { FolderCatalogEntry, FolderManifest } from '@/domain/folder-manifest';
import { messageIdSchema } from '@/domain/manifest';
import type { Checkpoint } from '@/domain/ports';
import type {
  BackupDocument,
  DeletionScope,
  DeletionWait,
  PreparedDeletion,
} from '@/domain/storage-deletion';
import { countDeletionDocuments, selectDocumentsForDeletion } from '@/domain/storage-deletion';

import {
  parseCatalogCaption,
  parseFolderCaption,
  parsePartCaption,
  partDocumentName,
} from './captions';
import type { TelegramRequest } from './flood-wait';
import { withFloodWait } from './flood-wait';

interface DeletionAccess {
  scoped(signal: AbortSignal): TelegramClient;
  loadFolder(entry: FolderCatalogEntry, signal: AbortSignal): Promise<FolderManifest>;
}

function fitsFolderManifest(size: number | undefined): boolean {
  return size !== undefined && size > 0 && size <= MAX_FOLDER_MANIFEST_SIZE;
}

function backupDocument(message: Message): BackupDocument | undefined {
  const { media, id, text } = message;

  if (media?.type !== 'document' || !messageIdSchema.safeParse(id).success) {
    return undefined;
  }
  const size = media.fileSize ?? 0;
  const part = parsePartCaption(text);
  if (part?.size === size && media.fileName === partDocumentName(part.uploadId, part.index)) {
    return { ...part, kind: 'part', messageId: id };
  }
  const file = parseCatalogCaption(text, id);
  if (
    file &&
    size > 0 &&
    size <= MAX_MANIFEST_SIZE &&
    media.fileName === `${file.id}.cloudtg.json`
  ) {
    return { ...file, kind: 'file' };
  }
  const folder = parseFolderCaption(text, id);
  if (
    folder &&
    fitsFolderManifest(media.fileSize) &&
    media.fileName === `${folder.id}.folder.cloudtg.json`
  ) {
    return { ...folder, kind: 'folder' };
  }
  return undefined;
}

function documentIdentity(message: Message): string | undefined {
  const media = message.media;
  // Preserve the full 64-bit Telegram document ID when comparing messages.
  return media?.type === 'document'
    ? JSON.stringify([media.raw.id.toString(), media.fileName, media.fileSize, message.text])
    : undefined;
}

async function* deletionHistory(
  client: TelegramClient,
  request: TelegramRequest,
  minId?: number,
): AsyncIterable<Message> {
  let iterator: AsyncIterableIterator<Message> | undefined;
  let maxId = 0;
  try {
    for (;;) {
      const next = await request(async () => {
        iterator ??=
          maxId || minId !== undefined
            ? client.iterHistory('me', {
                ...(minId === undefined ? {} : { minId }),
                ...(maxId ? { maxId } : {}),
              })
            : client.iterHistory('me');
        try {
          return await iterator.next();
        } catch (error) {
          // A failed history iterator is closed. Resume below the latest yielded message.
          iterator = undefined;
          throw error;
        }
      });
      if (next.done) {
        return;
      }
      maxId = next.value.id;
      yield next.value;
    }
  } finally {
    await iterator?.return?.();
  }
}

async function verifyApprovedDocuments(
  client: TelegramClient,
  messageIds: readonly number[],
  expected: ReadonlyMap<number, string | undefined>,
  signal: AbortSignal,
  request: TelegramRequest,
): Promise<Set<number>> {
  const present = new Set<number>();
  for (let index = 0; index < messageIds.length; index += 100) {
    assertNotAborted(signal);
    const batch = messageIds.slice(index, index + 100);
    const messages = await request(() => client.getMessages('me', batch));
    assertNotAborted(signal);
    for (const message of messages) {
      if (!message) {
        continue;
      }
      if (!batch.includes(message.id) || documentIdentity(message) !== expected.get(message.id)) {
        throw new BackupError(
          'CONFLICT',
          'Содержимое изменилось. Откройте подтверждение удаления заново.',
        );
      }
      present.add(message.id);
    }
  }
  return present;
}

async function checkNewFolderReferences(
  access: DeletionAccess,
  scope: DeletionScope,
  afterMessageId: number,
  fileDocumentIds: ReadonlySet<number>,
  signal: AbortSignal,
  request: TelegramRequest,
): Promise<{ readonly lastSeenMessageId: number; readonly checkedSnapshot: boolean }> {
  let lastSeenMessageId = afterMessageId;
  let checkedSnapshot = false;
  // Search may not have indexed a snapshot sent since the preview.
  for await (const message of deletionHistory(access.scoped(signal), request, afterMessageId)) {
    assertNotAborted(signal);
    if (message.id <= afterMessageId) {
      continue;
    }
    lastSeenMessageId = Math.max(lastSeenMessageId, message.id);
    const media = message.media;
    if (media?.type !== 'document' || !fitsFolderManifest(media.fileSize)) {
      continue;
    }
    const entry = parseFolderCaption(message.text, message.id);
    if (!entry?.fileCount || (scope.kind === 'folder' && entry.id !== scope.id)) {
      continue;
    }
    checkedSnapshot = true;
    let snapshot: FolderManifest;
    try {
      snapshot = await request(() => access.loadFolder(entry, signal));
    } catch (error) {
      assertNotAborted(signal);
      if (error instanceof BackupError && error.code === 'MISSING_PART') {
        continue;
      }
      throw error;
    }
    assertNotAborted(signal);
    const usesApprovedDocument = snapshot.files.some(
      ({ backup, parts }) =>
        fileDocumentIds.has(backup.messageId) ||
        parts.some(({ messageId }) => fileDocumentIds.has(messageId)),
    );
    if (usesApprovedDocument) {
      throw new BackupError(
        'CONFLICT',
        'Новая версия папки ссылается на документы из плана удаления. Откройте подтверждение удаления заново.',
      );
    }
  }
  return { lastSeenMessageId, checkedSnapshot };
}

export async function prepareTelegramDeletion(
  scope: DeletionScope,
  checkpoints: readonly Checkpoint[],
  signal: AbortSignal,
  access: DeletionAccess,
  onWait?: DeletionWait,
): Promise<PreparedDeletion> {
  const documents = new Map<number, BackupDocument>();
  const identities = new Map<number, string>();
  const previewRequest = withFloodWait(signal, onWait);
  let lastSeenMessageId = 0;
  // History includes recent uploads and orphan parts regardless of search indexing.
  for await (const message of deletionHistory(access.scoped(signal), previewRequest)) {
    assertNotAborted(signal);
    lastSeenMessageId = Math.max(lastSeenMessageId, message.id);
    const document = backupDocument(message);
    if (document) {
      const identity = documentIdentity(message);
      if (identity) {
        documents.set(message.id, document);
        identities.set(message.id, identity);
      }
    }
  }

  async function* snapshots(): AsyncIterable<FolderManifest> {
    for (const document of documents.values()) {
      assertNotAborted(signal);
      if (
        scope.kind !== 'folder' ||
        document.kind !== 'folder' ||
        document.id !== scope.id ||
        document.fileCount === null
      ) {
        continue;
      }
      try {
        yield await previewRequest(() => access.loadFolder(document, signal));
      } catch (error) {
        if (
          !(error instanceof BackupError) ||
          !['INVALID_DATA', 'MISSING_PART'].includes(error.code)
        ) {
          throw error;
        }
        // An unreadable snapshot supplies no evidence for attributing legacy parts.
      }
    }
  }

  const selected = await selectDocumentsForDeletion(
    scope,
    [...documents.values()],
    snapshots(),
    checkpoints,
  );
  assertNotAborted(signal);
  const expected = new Map(
    selected.map((item) => [item.messageId, identities.get(item.messageId)]),
  );
  const messageIds = [...expected.keys()];
  return {
    counts: countDeletionDocuments(selected),
    async remove(deleteSignal, onDeleted, onWait): ReturnType<PreparedDeletion['remove']> {
      const client = access.scoped(deleteSignal);
      let waitsCompleted = 0;
      const request = withFloodWait(deleteSignal, (remaining) => {
        if (remaining === undefined) {
          waitsCompleted += 1;
        }
        onWait?.(remaining);
      });
      const present = new Set(messageIds);
      const fileDocumentIds = selected
        .filter(({ kind }) => kind !== 'folder')
        .map(({ messageId }) => messageId);
      let checkedThrough = lastSeenMessageId;
      async function recheckDocuments(ids: readonly number[]): Promise<void> {
        let unchecked = ids.filter((id) => present.has(id));
        async function checkAttachments(): Promise<void> {
          const verified = await verifyApprovedDocuments(
            client,
            unchecked,
            expected,
            deleteSignal,
            request,
          );
          for (const id of unchecked) {
            if (!verified.has(id)) {
              present.delete(id);
            }
          }
          unchecked = [...verified];
        }
        await checkAttachments();
        let firstScan = true;
        for (;;) {
          const presentFileIds = new Set(fileDocumentIds.filter((id) => present.has(id)));
          if (presentFileIds.size === 0) {
            break;
          }
          const beforeHistory = waitsCompleted;
          const scan = await checkNewFolderReferences(
            access,
            scope,
            checkedThrough,
            presentFileIds,
            deleteSignal,
            request,
          );
          const historyWaited = beforeHistory !== waitsCompleted;
          const checkAgain =
            firstScan ||
            scan.checkedSnapshot ||
            (historyWaited && scan.lastSeenMessageId > checkedThrough);
          checkedThrough = scan.lastSeenMessageId;
          firstScan = false;
          const beforeAttachments = waitsCompleted;
          if (checkAgain || historyWaited) {
            // Recheck attachments after loading snapshots or waiting on history.
            await checkAttachments();
          }
          if (!checkAgain && beforeAttachments === waitsCompleted) {
            break;
          }
        }
      }
      await recheckDocuments(messageIds);
      assertNotAborted(deleteSignal);
      let deleted = 0;
      for (const kind of ['part', 'file', 'folder'] as const) {
        const ids = selected
          .filter((item) => item.kind === kind && present.has(item.messageId))
          .map((item) => item.messageId);
        for (let index = 0; index < ids.length; index += 100) {
          const batch = ids.slice(index, index + 100);
          // History checks and earlier deletes may have left these attachments stale.
          const beforeVerification = waitsCompleted;
          const verified = await verifyApprovedDocuments(
            client,
            batch,
            expected,
            deleteSignal,
            request,
          );
          let approvedIds = batch.filter((id) => verified.has(id));
          async function recheckBatch(): Promise<void> {
            await recheckDocuments(batch);
            approvedIds = batch.filter((id) => present.has(id));
          }
          if (beforeVerification !== waitsCompleted) {
            await recheckBatch();
          }
          await request(
            () =>
              approvedIds.length > 0
                ? client.deleteMessagesById('me', approvedIds)
                : Promise.resolve(),
            recheckBatch,
          );
          for (const id of batch) {
            present.delete(id);
          }
          if (approvedIds.length === 0) {
            continue;
          }
          deleted += approvedIds.length;
          onDeleted(deleted);
        }
      }
      return { deleted, messageIds };
    },
  };
}
