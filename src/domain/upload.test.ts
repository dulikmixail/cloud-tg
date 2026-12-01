import { describe, expect, it, vi } from 'vitest';

import { DemoTransport, MemoryCheckpoints } from '@/infrastructure/demo';

import { fingerprintFile, hashBlob } from './hashing';
import { restoreBackup } from './restore';
import { noProgress, RecordingSink, signal } from './test-helpers';
import { uploadBackup } from './upload';

async function preparePendingCleanup(
  file: File,
  chunkSize: number,
): Promise<{ readonly transport: DemoTransport; readonly store: MemoryCheckpoints }> {
  const transport = new DemoTransport();
  const store = new MemoryCheckpoints();
  const remove = store.remove.bind(store);
  vi.spyOn(store, 'remove')
    .mockRejectedValueOnce(new Error('checkpoint cleanup failed'))
    .mockImplementation(remove);
  await expect(
    uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress, chunkSize }),
  ).rejects.toThrow('checkpoint cleanup failed');
  expect(await store.list(transport.accountId)).toHaveLength(1);
  expect(await transport.listBackups(signal())).toHaveLength(1);
  return { transport, store };
}

describe('backup transfer', () => {
  it('deletes a demo backup with every part while leaving other backups intact', async () => {
    const transport = new DemoTransport();
    const store = new MemoryCheckpoints();
    const first = await uploadBackup(new File(['abcdefgh'], 'first.txt'), transport, store, {
      signal: signal(),
      onProgress: noProgress,
      chunkSize: 4,
    });
    const second = await uploadBackup(new File(['other'], 'second.txt'), transport, store, {
      signal: signal(),
      onProgress: noProgress,
      chunkSize: 4,
    });
    const manifest = await transport.loadManifest(first, signal());

    await transport.deleteBackup(first, signal());

    expect(await transport.listBackups(signal())).toEqual([second]);
    for (const part of manifest.parts) {
      expect(
        await transport.hasPart(part.messageId, { ...part, uploadId: first.id, signal: signal() }),
      ).toBe(false);
    }
    expect(await transport.findBackup(second.id, signal())).toEqual(second);
  });

  it('round-trips binary content across multiple parts and a fresh local index', async () => {
    const source = new File(
      [new Uint8Array([0, 255, 17, 1, 2, 3, 4, 0, 42, 99, 77])],
      'данные.bin',
      { lastModified: 42 },
    );
    const transport = new DemoTransport();
    const entry = await uploadBackup(source, transport, new MemoryCheckpoints(), {
      signal: signal(),
      onProgress: noProgress,
      chunkSize: 4,
    });
    const [rediscovered] = await transport.listBackups(signal());
    expect(rediscovered).toEqual(entry);
    const manifest = await transport.loadManifest(entry, signal());
    expect(manifest.parts.map((part) => part.size)).toEqual([4, 4, 3]);
    const sink = new RecordingSink();
    await restoreBackup(manifest, transport, sink, { signal: signal(), onProgress: noProgress });
    expect(sink.closed).toBe(true);
    expect(sink.aborted).toBe(false);
    expect(await new Blob(sink.buffers).arrayBuffer()).toEqual(await source.arrayBuffer());
  });

  it('resumes after a network failure without resending completed parts', async () => {
    const file = new File(['abcdefghijkl'], 'backup.txt');
    const transport = new DemoTransport();
    const store = new MemoryCheckpoints();
    const original = transport.uploadPart.bind(transport);
    const uploaded: number[] = [];
    let fail = true;
    vi.spyOn(transport, 'uploadPart').mockImplementation((request) => {
      if (request.index === 1 && fail) {
        fail = false;
        throw new Error('network');
      }
      uploaded.push(request.index);
      return original(request);
    });
    await expect(
      uploadBackup(file, transport, store, {
        signal: signal(),
        onProgress: noProgress,
        chunkSize: 4,
      }),
    ).rejects.toThrow('network');
    expect((await store.list('demo'))[0]?.parts).toHaveLength(1);
    expect(await transport.listBackups(signal())).toHaveLength(0);
    await uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress });
    expect(uploaded).toEqual([0, 1, 2]);
    expect(await store.list('demo')).toHaveLength(0);
  });

  it('recovers a sent part when saving its checkpoint failed', async () => {
    const file = new File(['abcdefgh'], 'backup.txt');
    const transport = new DemoTransport();
    const store = new MemoryCheckpoints();
    const save = store.put.bind(store);
    let calls = 0;
    vi.spyOn(store, 'put').mockImplementation((checkpoint) => {
      calls += 1;
      if (calls === 2) {
        throw new Error('disk unavailable');
      }
      return save(checkpoint);
    });
    const uploads = vi.spyOn(transport, 'uploadPart');
    await expect(
      uploadBackup(file, transport, store, {
        signal: signal(),
        onProgress: noProgress,
        chunkSize: 4,
      }),
    ).rejects.toThrow('disk unavailable');
    await uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress });
    expect(uploads).toHaveBeenCalledTimes(2);
  });

  it('does not publish a second manifest after checkpoint cleanup failed', async () => {
    const file = new File(['abcdef'], 'backup.txt');
    const { transport, store } = await preparePendingCleanup(file, 4);
    const commit = vi.spyOn(transport, 'commitBackup');
    const upload = vi.spyOn(transport, 'uploadPart');
    const loadManifest = vi.spyOn(transport, 'loadManifest');
    await uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress });
    expect(loadManifest).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(await transport.listBackups(signal())).toHaveLength(1);
    expect(await store.list(transport.accountId)).toHaveLength(0);
  });

  it('preserves the checkpoint when a committed backup has a missing part', async () => {
    const file = new File(['abcdef'], 'backup.txt');
    const { transport, store } = await preparePendingCleanup(file, 4);
    const pending = await store.list(transport.accountId);
    vi.spyOn(transport, 'hasPart').mockResolvedValueOnce(false);
    const commit = vi.spyOn(transport, 'commitBackup');
    const upload = vi.spyOn(transport, 'uploadPart');

    await expect(
      uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress }),
    ).rejects.toMatchObject({ code: 'MISSING_PART' });
    expect(await store.list(transport.accountId)).toEqual(pending);
    expect(commit).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('rejects changed middle bytes after a committed backup failed to clear its checkpoint', async () => {
    const bytes = new Uint8Array(256 * 1024).fill(17);
    const original = new File([bytes], 'original.bin', { lastModified: 42 });
    const { transport, store } = await preparePendingCleanup(original, 64 * 1024);
    const pending = await store.list(transport.accountId);
    const commit = vi.spyOn(transport, 'commitBackup');
    const upload = vi.spyOn(transport, 'uploadPart');
    bytes[150_000] = 18;
    const changed = new File([bytes], 'original.bin', { lastModified: 42 });
    expect(await fingerprintFile(changed, signal())).toBe(
      await fingerprintFile(original, signal()),
    );

    await expect(
      uploadBackup(changed, transport, store, { signal: signal(), onProgress: noProgress }),
    ).rejects.toMatchObject({ code: 'CHECKSUM' });
    expect(await store.list(transport.accountId)).toEqual(pending);
    expect(commit).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();

    await uploadBackup(original, transport, store, { signal: signal(), onProgress: noProgress });
    expect(await store.list(transport.accountId)).toHaveLength(0);
    expect(commit).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('preserves the checkpoint when the committed manifest cannot be loaded', async () => {
    const file = new File(['abcdef'], 'backup.txt');
    const { transport, store } = await preparePendingCleanup(file, 4);
    const pending = await store.list(transport.accountId);
    vi.spyOn(transport, 'loadManifest').mockRejectedValue(new Error('manifest unavailable'));

    await expect(
      uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress }),
    ).rejects.toThrow('manifest unavailable');
    expect(await store.list(transport.accountId)).toEqual(pending);
  });

  it('compares the source with committed manifest hashes rather than checkpoint hashes', async () => {
    const file = new File(['abcdef'], 'backup.txt');
    const { transport, store } = await preparePendingCleanup(file, 4);
    const pending = await store.list(transport.accountId);
    const loadManifest = transport.loadManifest.bind(transport);
    vi.spyOn(transport, 'loadManifest').mockImplementation(async (entry, abortSignal) => {
      const manifest = await loadManifest(entry, abortSignal);
      return {
        ...manifest,
        parts: manifest.parts.map((part, index) =>
          index === manifest.parts.length - 1 ? { ...part, sha256: '0'.repeat(64) } : part,
        ),
      };
    });

    await expect(
      uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress }),
    ).rejects.toMatchObject({ code: 'CHECKSUM' });
    expect(await store.list(transport.accountId)).toEqual(pending);
  });

  it.each(['id', 'name', 'size'] as const)(
    'rejects a committed manifest whose %s does not match the selected source',
    async (field) => {
      const file = new File(['abcdef'], 'backup.txt');
      const { transport, store } = await preparePendingCleanup(file, 4);
      const pending = await store.list(transport.accountId);
      const loadManifest = transport.loadManifest.bind(transport);
      vi.spyOn(transport, 'loadManifest').mockImplementation(async (entry, abortSignal) => {
        const manifest = await loadManifest(entry, abortSignal);
        if (field === 'id') {
          return { ...manifest, id: crypto.randomUUID() };
        }
        if (field === 'name') {
          return { ...manifest, name: 'other.txt' };
        }
        return { ...manifest, size: 0, parts: [] };
      });

      await expect(
        uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress }),
      ).rejects.toMatchObject({ code: 'INVALID_DATA' });
      expect(await store.list(transport.accountId)).toEqual(pending);
    },
  );

  it('preserves the checkpoint when the committed manifest has an invalid part layout', async () => {
    const file = new File(['abcdef'], 'backup.txt');
    const { transport, store } = await preparePendingCleanup(file, 4);
    const pending = await store.list(transport.accountId);
    const loadManifest = transport.loadManifest.bind(transport);
    vi.spyOn(transport, 'loadManifest').mockImplementation(async (entry, abortSignal) => {
      const manifest = await loadManifest(entry, abortSignal);
      return { ...manifest, parts: manifest.parts.toReversed() };
    });

    await expect(
      uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress }),
    ).rejects.toThrow();
    expect(await store.list(transport.accountId)).toEqual(pending);
  });

  it('preserves the checkpoint when committed source verification is paused', async () => {
    const file = new File(['abcdef'], 'backup.txt');
    const { transport, store } = await preparePendingCleanup(file, 4);
    const pending = await store.list(transport.accountId);
    const controller = new AbortController();

    await expect(
      uploadBackup(file, transport, store, {
        signal: controller.signal,
        onProgress(progress) {
          if (progress.stage === 'hashing' && progress.part === 2) {
            controller.abort();
          }
        },
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(controller.signal.aborted).toBe(true);
    expect(await store.list(transport.accountId)).toEqual(pending);
  });

  it('honors cancellation after loading a committed empty-file manifest', async () => {
    const file = new File([], 'empty.txt');
    const { transport, store } = await preparePendingCleanup(file, 4);
    const pending = await store.list(transport.accountId);
    const controller = new AbortController();
    const loadManifest = transport.loadManifest.bind(transport);
    vi.spyOn(transport, 'loadManifest').mockImplementation(async (entry, abortSignal) => {
      const manifest = await loadManifest(entry, abortSignal);
      controller.abort();
      return manifest;
    });

    await expect(
      uploadBackup(file, transport, store, {
        signal: controller.signal,
        onProgress: noProgress,
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(await store.list(transport.accountId)).toEqual(pending);
  });

  it('detects changed middle bytes even if size, timestamp and fingerprint samples match', async () => {
    const bytes = new Uint8Array(512 * 1024).fill(17);
    const file = new File([bytes], 'original.bin', { lastModified: 5 });
    const transport = new DemoTransport();
    const store = new MemoryCheckpoints();
    const upload = transport.uploadPart.bind(transport);
    vi.spyOn(transport, 'uploadPart').mockImplementation((request) => {
      if (request.index === 4) {
        throw new Error('network');
      }
      return upload(request);
    });
    await expect(
      uploadBackup(file, transport, store, {
        signal: signal(),
        onProgress: noProgress,
        chunkSize: 64 * 1024,
      }),
    ).rejects.toThrow('network');
    bytes[150_000] = 18;
    const changed = new File([bytes], 'original.bin', { lastModified: 5 });
    await expect(
      uploadBackup(changed, transport, store, { signal: signal(), onProgress: noProgress }),
    ).rejects.toMatchObject({ code: 'CHECKSUM' });
    expect(await transport.listBackups(signal())).toHaveLength(0);
  });

  it('rejects resuming when a completed part was deleted from cloud', async () => {
    const transport = new DemoTransport();
    const store = new MemoryCheckpoints();
    const file = new File(['abcdefgh'], 'file.txt');
    const upload = transport.uploadPart.bind(transport);
    vi.spyOn(transport, 'uploadPart').mockImplementation((request) => {
      if (request.index === 1) {
        throw new Error('network');
      }
      return upload(request);
    });
    await expect(
      uploadBackup(file, transport, store, {
        signal: signal(),
        onProgress: noProgress,
        chunkSize: 4,
      }),
    ).rejects.toThrow();
    vi.spyOn(transport, 'hasPart').mockResolvedValue(false);
    await expect(
      uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress }),
    ).rejects.toMatchObject({ code: 'MISSING_PART' });
  });

  it('saves an acknowledged part before honoring pause and resumes afterward', async () => {
    const file = new File(['abcdefgh'], 'backup.txt');
    const transport = new DemoTransport();
    const store = new MemoryCheckpoints();
    const controller = new AbortController();
    const upload = transport.uploadPart.bind(transport);
    vi.spyOn(transport, 'uploadPart').mockImplementation(async (request) => {
      const result = await upload(request);
      controller.abort();
      return result;
    });
    await expect(
      uploadBackup(file, transport, store, {
        signal: controller.signal,
        onProgress: noProgress,
        chunkSize: 4,
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect((await store.list('demo'))[0]?.parts).toHaveLength(1);
    await uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress });
    expect(await transport.listBackups(signal())).toHaveLength(1);
  });

  it('keeps checkpoints isolated between accounts', async () => {
    const store = new MemoryCheckpoints();
    const transport = new DemoTransport();
    vi.spyOn(transport, 'uploadPart').mockRejectedValue(new Error('network'));
    await expect(
      uploadBackup(new File(['a'], 'a.txt'), transport, store, {
        signal: signal(),
        onProgress: noProgress,
      }),
    ).rejects.toThrow();
    expect(await store.list('another-account')).toHaveLength(0);
    expect(await store.list('demo')).toHaveLength(1);
  });

  it('supports zero-byte files without uploading a zero-byte Telegram document', async () => {
    const transport = new DemoTransport();
    const upload = vi.spyOn(transport, 'uploadPart');
    const entry = await uploadBackup(
      new File([], 'empty.txt'),
      transport,
      new MemoryCheckpoints(),
      { signal: signal(), onProgress: noProgress },
    );
    const sink = new RecordingSink();
    await restoreBackup(await transport.loadManifest(entry, signal()), transport, sink, {
      signal: signal(),
      onProgress: noProgress,
    });
    expect(upload).not.toHaveBeenCalled();
    expect(sink.closed).toBe(true);
    expect(await sink.text()).toBe('');
  });

  it('does not write anything when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const store = new MemoryCheckpoints();
    await expect(
      uploadBackup(new File(['a'], 'a.txt'), new DemoTransport(), store, {
        signal: controller.signal,
        onProgress: noProgress,
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(await store.list('demo')).toHaveLength(0);
  });

  it('hashes the actual bytes using SHA-256', async () => {
    expect(await hashBlob(new Blob(['abc']), signal())).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
