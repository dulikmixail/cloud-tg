import type { Message, TelegramClient } from '@mtcute/web';

import { MAX_FOLDER_MANIFEST_SIZE, MAX_MANIFEST_SIZE } from '@/domain/constants';
import { assertNotAborted, BackupError } from '@/domain/errors';
import type { FolderCatalogEntry, FolderManifest } from '@/domain/folder-manifest';
import { messageIdSchema } from '@/domain/manifest';
import type { Checkpoint } from '@/domain/ports';
import type { BackupDocument, DeletionScope, PreparedDeletion } from '@/domain/storage-deletion';
import { countDeletionDocuments, selectDocumentsForDeletion } from '@/domain/storage-deletion';

import {
  parseCatalogCaption,
  parseFolderCaption,
  parsePartCaption,
  partDocumentName,
} from './captions';

interface DeletionAccess {
  scoped(signal: AbortSignal): TelegramClient;
  loadFolder(entry: FolderCatalogEntry, signal: AbortSignal): Promise<FolderManifest>;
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
    size > 0 &&
    size <= MAX_FOLDER_MANIFEST_SIZE &&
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

export async function prepareTelegramDeletion(
  scope: DeletionScope,
  checkpoints: readonly Checkpoint[],
  signal: AbortSignal,
  access: DeletionAccess,
): Promise<PreparedDeletion> {
  const documents = new Map<number, BackupDocument>();
  const identities = new Map<number, string>();
  // History includes recent uploads and orphan parts regardless of search indexing.
  for await (const message of access.scoped(signal).iterHistory('me')) {
    assertNotAborted(signal);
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
        yield await access.loadFolder(document, signal);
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
    async remove(deleteSignal, onDeleted): ReturnType<PreparedDeletion['remove']> {
      const client = access.scoped(deleteSignal);
      const present = new Set<number>();
      // Recheck the approved IDs before any deletion. Telegram can replace media
      // in place while the user is reading the confirmation screen.
      for (let index = 0; index < messageIds.length; index += 100) {
        assertNotAborted(deleteSignal);
        const batch = messageIds.slice(index, index + 100);
        const messages = await client.getMessages('me', batch);
        for (const message of messages) {
          if (!message) {
            continue;
          }
          if (
            !batch.includes(message.id) ||
            documentIdentity(message) !== expected.get(message.id)
          ) {
            throw new BackupError(
              'CONFLICT',
              'Содержимое изменилось. Откройте подтверждение удаления заново.',
            );
          }
          present.add(message.id);
        }
      }

      assertNotAborted(deleteSignal);
      let deleted = 0;
      for (const kind of ['part', 'file', 'folder'] as const) {
        const ids = selected
          .filter((item) => item.kind === kind && present.has(item.messageId))
          .map((item) => item.messageId);
        for (let index = 0; index < ids.length; index += 100) {
          assertNotAborted(deleteSignal);
          const batch = ids.slice(index, index + 100);
          await client.deleteMessagesById('me', batch);
          deleted += batch.length;
          onDeleted(deleted);
        }
      }
      return { deleted, messageIds };
    },
  };
}
