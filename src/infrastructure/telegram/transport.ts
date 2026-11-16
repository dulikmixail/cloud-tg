import type { Message, TelegramClient } from '@mtcute/web';
import { InputMedia } from '@mtcute/web';

import { MANIFEST_MARKER, MAX_MANIFEST_SIZE, MEBIBYTE, PART_MARKER } from '@/domain/constants';
import { assertNotAborted, BackupError } from '@/domain/errors';
import type { CatalogEntry, Manifest, Part } from '@/domain/manifest';
import { metadataFromManifest, parseManifest } from '@/domain/manifest';
import type { BackupTransport, FindPartRequest, UploadPartRequest } from '@/domain/ports';

import { manifestCaption, parseCatalogCaption, parsePartCaption, partCaption } from './captions';

export class TelegramTransport implements BackupTransport {
  public constructor(
    private readonly client: TelegramClient,
    public readonly accountId: string,
  ) {}

  private scoped(signal: AbortSignal): TelegramClient {
    assertNotAborted(signal);
    return this.client.withParams({
      abortSignal: signal,
      floodSleepThreshold: 0,
      maxRetryCount: 3,
    });
  }

  public async listBackups(signal: AbortSignal): Promise<readonly CatalogEntry[]> {
    const entries = new Map<string, CatalogEntry>();
    for await (const message of this.scoped(signal).iterSearchMessages({
      chatId: 'me',
      query: MANIFEST_MARKER,
    })) {
      assertNotAborted(signal);
      const entry = parseCatalogCaption(message.text, message.id);
      if (entry && message.media?.type === 'document' && !entries.has(entry.id)) {
        entries.set(entry.id, entry);
      }
    }
    return [...entries.values()].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public async findBackup(
    uploadId: string,
    signal: AbortSignal,
  ): Promise<CatalogEntry | undefined> {
    for await (const message of this.scoped(signal).iterSearchMessages({
      chatId: 'me',
      query: `${MANIFEST_MARKER} ${uploadId}`,
    })) {
      assertNotAborted(signal);
      const entry = parseCatalogCaption(message.text, message.id);
      if (entry?.id === uploadId && message.media?.type === 'document') {
        return entry;
      }
    }
    return undefined;
  }

  public async uploadPart(request: UploadPartRequest): Promise<Part> {
    const client = this.scoped(request.signal);
    const name = `${request.uploadId}.part-${String(request.index).padStart(4, '0')}.bin`;
    const file = await client.uploadFile({
      file: new File([request.data], name, { type: 'application/octet-stream' }),
      abortSignal: request.signal,
      partSize: 512,
      requestsPerConnection: 1,
      progressCallback: request.onProgress,
    });
    assertNotAborted(request.signal);
    const message = await client.sendMedia('me', InputMedia.document(file), {
      caption: partCaption({
        uploadId: request.uploadId,
        index: request.index,
        size: request.data.size,
        sha256: request.sha256,
      }),
    });
    return {
      index: request.index,
      size: request.data.size,
      sha256: request.sha256,
      messageId: message.id,
    };
  }

  public async findPart(request: FindPartRequest): Promise<Part | undefined> {
    for await (const message of this.scoped(request.signal).iterSearchMessages({
      chatId: 'me',
      query: `${PART_MARKER} ${request.uploadId}`,
    })) {
      assertNotAborted(request.signal);
      const info = parsePartCaption(message.text);
      if (
        info?.uploadId === request.uploadId &&
        info.index === request.index &&
        info.size === request.size &&
        info.sha256 === request.sha256 &&
        message.media?.type === 'document' &&
        message.media.fileSize === request.size
      ) {
        return { index: info.index, size: info.size, sha256: info.sha256, messageId: message.id };
      }
    }
    return undefined;
  }

  private async getDocument(messageId: number, signal: AbortSignal): Promise<Message> {
    // Resolve by message ID on each download, refreshing Telegram file references.
    const [message] = await this.scoped(signal).getMessages('me', [messageId]);
    if (!message || message.media?.type !== 'document') {
      throw new BackupError('MISSING_PART', 'Часть копии или её описание удалены из Telegram.');
    }
    return message;
  }

  public async hasPart(part: Part, signal: AbortSignal): Promise<boolean> {
    const [message] = await this.scoped(signal).getMessages('me', [part.messageId]);
    return message?.media?.type === 'document' && message.media.fileSize === part.size;
  }

  public async commitBackup(manifest: Manifest, signal: AbortSignal): Promise<CatalogEntry> {
    const client = this.scoped(signal);
    const json = JSON.stringify(manifest);
    const document = new File([json], `${manifest.id}.cloudtg.json`, { type: 'application/json' });
    if (document.size > MAX_MANIFEST_SIZE) {
      throw new BackupError('LIMIT', 'Слишком большое описание копии.');
    }
    const uploaded = await client.uploadFile({ file: document, abortSignal: signal });
    assertNotAborted(signal);
    const metadata = metadataFromManifest(manifest);
    const message = await client.sendMedia('me', InputMedia.document(uploaded), {
      caption: manifestCaption(metadata),
    });
    return { ...metadata, messageId: message.id };
  }

  public async loadManifest(entry: CatalogEntry, signal: AbortSignal): Promise<Manifest> {
    const message = await this.getDocument(entry.messageId, signal);
    if (parseCatalogCaption(message.text, message.id)?.id !== entry.id) {
      throw new BackupError('INVALID_DATA', 'Описание копии изменено. Обновите список файлов.');
    }
    const media = message.media;
    if (media?.type !== 'document' || (media.fileSize ?? Infinity) > MAX_MANIFEST_SIZE) {
      throw new BackupError('INVALID_DATA', 'Некорректный размер описания копии.');
    }
    const bytes = await this.scoped(signal).downloadAsBuffer(media, { abortSignal: signal });
    const manifest = parseManifest(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (
      manifest.id !== entry.id ||
      manifest.size !== entry.size ||
      manifest.name !== entry.name ||
      manifest.createdAt !== entry.createdAt ||
      manifest.parts.length !== entry.partCount
    ) {
      throw new BackupError('INVALID_DATA', 'Описание копии не совпадает с записью в каталоге.');
    }
    return manifest;
  }

  public async deleteBackup(entry: CatalogEntry, signal: AbortSignal): Promise<void> {
    const manifest = await this.loadManifest(entry, signal);
    const client = this.scoped(signal);
    const descriptionIds = new Set([entry.messageId]);
    for await (const message of client.iterSearchMessages({
      chatId: 'me',
      query: `${MANIFEST_MARKER} ${entry.id}`,
    })) {
      assertNotAborted(signal);
      const duplicate = parseCatalogCaption(message.text, message.id);
      if (duplicate?.id !== entry.id || message.media?.type !== 'document') {
        continue;
      }
      if (descriptionIds.has(duplicate.messageId)) {
        continue;
      }
      const duplicateManifest = await this.loadManifest(duplicate, signal);
      if (JSON.stringify(duplicateManifest.parts) !== JSON.stringify(manifest.parts)) {
        throw new BackupError(
          'CONFLICT',
          'Найдены разные описания одной копии. Удаление отменено.',
        );
      }
      descriptionIds.add(duplicate.messageId);
    }
    // A manifest is a user-editable Telegram document. Verify every referenced
    // message before deleting anything, so it cannot point at unrelated messages.
    for (let index = 0; index < manifest.parts.length; index += 100) {
      const batch = manifest.parts.slice(index, index + 100);
      const messages = await client.getMessages(
        'me',
        batch.map((part) => part.messageId),
      );
      for (const [offset, part] of batch.entries()) {
        const message = messages[offset];
        if (!message) {
          continue;
        }
        const caption = parsePartCaption(message.text);
        if (
          caption?.uploadId !== manifest.id ||
          caption.index !== part.index ||
          caption.size !== part.size ||
          caption.sha256 !== part.sha256 ||
          message.media?.type !== 'document' ||
          message.media.fileSize !== part.size
        ) {
          throw new BackupError(
            'INVALID_DATA',
            'Части копии не совпадают с описанием. Удаление отменено.',
          );
        }
      }
    }
    for (let index = 0; index < manifest.parts.length; index += 100) {
      assertNotAborted(signal);
      await client.deleteMessagesById(
        'me',
        manifest.parts.slice(index, index + 100).map((part) => part.messageId),
      );
    }
    const descriptions = [...descriptionIds];
    for (let index = 0; index < descriptions.length; index += 100) {
      assertNotAborted(signal);
      await client.deleteMessagesById('me', descriptions.slice(index, index + 100));
    }
  }

  public async *downloadPart(part: Part, signal: AbortSignal): AsyncIterable<Uint8Array> {
    const message = await this.getDocument(part.messageId, signal);
    const media = message.media;
    if (media?.type !== 'document' || media.fileSize !== part.size) {
      throw new BackupError('INVALID_DATA', 'Не совпадает размер части в Telegram.');
    }
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    // The iterable alone eagerly buffers downloads; a Web Stream supplies backpressure.
    const reader = this.scoped(combined)
      .downloadAsStream(media, {
        abortSignal: combined,
        highWaterMark: 2 * MEBIBYTE,
        partSize: 512,
        fileSize: part.size,
        stallTimeout: 60_000,
      })
      .getReader();
    try {
      for (;;) {
        assertNotAborted(signal);
        const result = await reader.read();
        if (result.done) {
          break;
        }
        yield result.value;
      }
    } finally {
      controller.abort();
      await reader.cancel();
      reader.releaseLock();
    }
  }
}
