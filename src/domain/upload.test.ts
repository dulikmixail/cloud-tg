import { describe, expect, it, vi } from 'vitest';

import { DemoTransport, MemoryCheckpoints } from '@/infrastructure/demo';

import { hashBlob } from './hashing';
import { restoreBackup } from './restore';
import { noProgress, RecordingSink, signal } from './test-helpers';
import { uploadBackup } from './upload';

describe('backup transfer', () => {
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
    const transport = new DemoTransport();
    const store = new MemoryCheckpoints();
    const remove = store.remove.bind(store);
    vi.spyOn(store, 'remove').mockRejectedValueOnce(new Error('disk')).mockImplementation(remove);
    const commit = vi.spyOn(transport, 'commitBackup');
    await expect(
      uploadBackup(file, transport, store, {
        signal: signal(),
        onProgress: noProgress,
        chunkSize: 4,
      }),
    ).rejects.toThrow('disk');
    await uploadBackup(file, transport, store, { signal: signal(), onProgress: noProgress });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(await transport.listBackups(signal())).toHaveLength(1);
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
