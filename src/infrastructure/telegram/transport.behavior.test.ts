import type { TelegramClient } from '@mtcute/web';
import { describe, expect, it, vi } from 'vitest';

import { fingerprintFile, hashBlob } from '@/domain/hashing';
import { uploadBackup } from '@/domain/upload';
import { MemoryCheckpoints } from '@/infrastructure/demo';

import { TelegramTransport } from './transport';

const signal = (): AbortSignal => new AbortController().signal;

async function collect(bytes: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
  const result: Uint8Array[] = [];
  for await (const chunk of bytes) {
    result.push(chunk);
  }
  return result;
}

describe('Telegram file adapter', () => {
  it('keeps the checkpoint if a same-size document no longer identifies the saved part', async () => {
    const file = new File(['data'], 'copy.txt');
    const operationSignal = signal();
    const store = new MemoryCheckpoints();
    const checkpoint = {
      id: crypto.randomUUID(),
      accountId: 'account',
      name: file.name,
      size: file.size,
      mimeType: file.type,
      lastModified: file.lastModified,
      fingerprint: await fingerprintFile(file, operationSignal),
      chunkSize: 4,
      createdAt: new Date().toISOString(),
      parts: [{ index: 0, messageId: 42, size: 4, sha256: await hashBlob(file, operationSignal) }],
    };
    await store.put(checkpoint);
    const client = {
      withParams: vi.fn().mockReturnThis(),
      iterSearchMessages: vi.fn().mockReturnValue([]),
      getMessages: vi
        .fn()
        .mockResolvedValue([{ id: 42, text: '', media: { type: 'document', fileSize: 4 } }]),
      uploadFile: vi.fn(),
      sendMedia: vi.fn().mockResolvedValue({ id: 43 }),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    await expect(
      uploadBackup(file, transport, store, {
        signal: operationSignal,
        onProgress: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'MISSING_PART' });
    expect(await store.list('account')).toEqual([checkpoint]);
    expect(client.uploadFile).not.toHaveBeenCalled();
    expect(client.sendMedia).not.toHaveBeenCalled();
  });

  it('resolves a fresh file reference by message ID before downloading', async () => {
    const media = { type: 'document', fileSize: 4, fileId: 'fresh-reference' };
    const client = {
      withParams: vi.fn().mockReturnThis(),
      getMessages: vi.fn().mockResolvedValue([{ id: 42, media }]),
      downloadAsStream: vi.fn().mockReturnValue(
        new ReadableStream<Uint8Array>({
          start(controller): void {
            controller.enqueue(new Uint8Array([1, 2, 3, 4]));
            controller.close();
          },
        }),
      ),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    const part = { index: 0, size: 4, sha256: 'a'.repeat(64), messageId: 42 };

    expect(await collect(transport.downloadPart(part, signal()))).toEqual([
      new Uint8Array([1, 2, 3, 4]),
    ]);
    expect(client.getMessages).toHaveBeenCalledWith('me', [42]);
    expect(client.downloadAsStream).toHaveBeenCalledWith(media, expect.any(Object));
  });

  it('seeks to an aligned offset and stops after the requested bytes', async () => {
    const offset = 64 * 1024;
    const media = { type: 'document', fileSize: 3 * offset };
    const cancel = vi.fn();
    const client = {
      withParams: vi.fn().mockReturnThis(),
      getMessages: vi.fn().mockResolvedValue([{ id: 42, media }]),
      downloadAsStream: vi.fn().mockReturnValue(
        new ReadableStream<Uint8Array>({
          start(controller): void {
            controller.enqueue(new Uint8Array([1, 2, 3, 4, 5]));
          },
          cancel,
        }),
      ),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    const part = { index: 0, size: media.fileSize, sha256: 'a'.repeat(64), messageId: 42 };

    expect(
      await collect(transport.downloadPart(part, signal(), { start: offset + 1, end: offset + 4 })),
    ).toEqual([new Uint8Array([2, 3, 4])]);
    expect(client.downloadAsStream).toHaveBeenCalledWith(
      media,
      expect.objectContaining({ offset, partSize: 64 }),
    );
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('reports a vanished message and preserves network failures', async () => {
    const client = {
      withParams: vi.fn().mockReturnThis(),
      getMessages: vi
        .fn()
        .mockResolvedValueOnce([undefined])
        .mockRejectedValueOnce(new Error('offline')),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    const part = { index: 0, size: 4, sha256: 'a'.repeat(64), messageId: 42 };

    await expect(collect(transport.downloadPart(part, signal()))).rejects.toMatchObject({
      code: 'MISSING_PART',
    });
    await expect(collect(transport.downloadPart(part, signal()))).rejects.toThrow('offline');
  });

  it('does not issue a request after cancellation', async () => {
    const client = { withParams: vi.fn().mockReturnThis(), getMessages: vi.fn() };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    const controller = new AbortController();
    controller.abort();

    await expect(
      collect(
        transport.downloadPart(
          { index: 0, size: 4, sha256: 'a'.repeat(64), messageId: 42 },
          controller.signal,
        ),
      ),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(client.getMessages).not.toHaveBeenCalled();
  });

  it('does not send a part if cancellation occurs after file upload', async () => {
    const controller = new AbortController();
    const client = {
      withParams: vi.fn().mockReturnThis(),
      uploadFile: vi.fn().mockImplementation(() => {
        controller.abort();
        return Promise.resolve({});
      }),
      sendMedia: vi.fn(),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');

    await expect(
      transport.uploadPart({
        uploadId: '2d150b28-d8db-4116-966b-422a20f298d3',
        index: 0,
        data: new Blob(['test']),
        sha256: 'a'.repeat(64),
        signal: controller.signal,
        onProgress: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(client.sendMedia).not.toHaveBeenCalled();
  });

  it('recovers an ambiguously sent part without sending it twice', async () => {
    const file = new File(['test'], 'test.txt', { lastModified: 42 });
    const digest = await hashBlob(file, signal());
    let sentPart:
      { id: number; text: string; media: { type: string; fileSize: number } } | undefined;
    const client = {
      withParams: vi.fn().mockReturnThis(),
      uploadFile: vi.fn().mockResolvedValue({}),
      sendMedia: vi.fn((_chat: string, _media: unknown, options: { caption: string }) => {
        if (!sentPart) {
          sentPart = { id: 42, text: options.caption, media: { type: 'document', fileSize: 4 } };
          return Promise.reject(new Error('response lost after send'));
        }
        return Promise.resolve({ id: 43 });
      }),
      iterSearchMessages: vi.fn(async function* (options: { query: string }) {
        await Promise.resolve();
        if (options.query.startsWith('#cloudtg_part_v1') && sentPart) {
          yield sentPart;
        }
      }),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    const checkpoints = new MemoryCheckpoints();
    const options = { signal: signal(), chunkSize: 4, onProgress: vi.fn() };

    await expect(uploadBackup(file, transport, checkpoints, options)).rejects.toThrow(
      'response lost after send',
    );
    expect(await checkpoints.list('account')).toHaveLength(1);
    const entry = await uploadBackup(file, transport, checkpoints, options);

    expect(entry.partCount).toBe(1);
    expect(client.sendMedia).toHaveBeenCalledTimes(2);
    expect(client.uploadFile).toHaveBeenCalledTimes(2);
    expect(await checkpoints.list('account')).toEqual([]);
    expect(sentPart?.text).toContain(digest);
  });

  it('accepts an ambiguously sent manifest after checking the source and remote parts', async () => {
    const file = new File(['test'], 'test.txt', { lastModified: 42 });
    let manifestBytes: Uint8Array | undefined;
    const sentDocuments = new Map<
      number,
      { id: number; text: string; media: { type: string; fileSize: number } }
    >();
    const client = {
      withParams: vi.fn().mockReturnThis(),
      uploadFile: vi.fn(async (options: { file: File }) => {
        if (options.file.name.endsWith('.cloudtg.json')) {
          manifestBytes = new TextEncoder().encode(await options.file.text());
        }
        return {};
      }),
      sendMedia: vi.fn((_chat: string, _media: unknown, options: { caption: string }) => {
        const isManifest = options.caption.startsWith('#cloudtg_manifest_v1');
        const id = isManifest ? 43 : 42;
        sentDocuments.set(id, {
          id,
          text: options.caption,
          media: { type: 'document', fileSize: isManifest ? (manifestBytes?.byteLength ?? 0) : 4 },
        });
        return isManifest
          ? Promise.reject(new Error('manifest response lost'))
          : Promise.resolve({ id });
      }),
      iterSearchMessages: vi.fn(async function* (options: { query: string }) {
        await Promise.resolve();
        const sentManifest = sentDocuments.get(43);
        if (options.query.startsWith('#cloudtg_manifest_v1') && sentManifest) {
          yield sentManifest;
        }
      }),
      getMessages: vi.fn((_chat: string, ids: number[]) =>
        Promise.resolve(ids.map((id) => sentDocuments.get(id))),
      ),
      downloadAsBuffer: vi.fn().mockImplementation(() => Promise.resolve(manifestBytes)),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    const checkpoints = new MemoryCheckpoints();
    const options = { signal: signal(), chunkSize: 4, onProgress: vi.fn() };

    await expect(uploadBackup(file, transport, checkpoints, options)).rejects.toThrow(
      'manifest response lost',
    );
    expect(await checkpoints.list('account')).toHaveLength(1);
    const entry = await uploadBackup(file, transport, checkpoints, options);

    expect(entry.messageId).toBe(43);
    expect(client.getMessages).toHaveBeenLastCalledWith('me', [43, 42]);
    expect(client.sendMedia).toHaveBeenCalledTimes(2);
    expect(client.uploadFile).toHaveBeenCalledTimes(2);
    expect(await checkpoints.list('account')).toEqual([]);
  });
});
