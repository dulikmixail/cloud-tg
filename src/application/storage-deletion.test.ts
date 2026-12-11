import { describe, expect, it, vi } from 'vitest';

import type { Checkpoint } from '@/domain/ports';
import { noProgress, signal } from '@/domain/test-helpers';
import { DemoTransport, MemoryCheckpoints } from '@/infrastructure/demo';

import { prepareStorageDeletion } from './storage-deletion';

function checkpoint(accountId: string, folderId?: string): Checkpoint {
  return {
    id: crypto.randomUUID(),
    accountId,
    name: 'a.txt',
    size: 1,
    mimeType: '',
    lastModified: 1,
    fingerprint: 'a'.repeat(64),
    chunkSize: 1,
    createdAt: new Date().toISOString(),
    parts: [],
    ...(folderId ? { folder: { id: folderId, key: 'a'.repeat(64) } } : {}),
  };
}

describe('cleanup of local upload checkpoints', () => {
  it('clears only checkpoints for the folder in the current account', async () => {
    const transport = new DemoTransport();
    const store = new MemoryCheckpoints();
    const id = crypto.randomUUID();
    const own = checkpoint(transport.accountId, id);
    const unrelated = checkpoint(transport.accountId, crypto.randomUUID());
    const otherAccount = checkpoint('other-account', id);
    await Promise.all([store.put(own), store.put(unrelated), store.put(otherAccount)]);
    const clearFolderFiles = vi.spyOn(store, 'clearFolderFiles');

    const plan = await prepareStorageDeletion(
      { kind: 'folder', id, name: 'Test' },
      transport,
      store,
      signal(),
    );
    expect(plan.checkpointCount).toBe(1);
    expect(await store.list(transport.accountId)).toHaveLength(2);
    await expect(plan.run(signal(), noProgress)).resolves.toMatchObject({
      clearedCheckpoints: 1,
      cleanupFailed: false,
    });
    expect(await store.list(transport.accountId)).toEqual([unrelated]);
    expect(await store.list('other-account')).toEqual([otherAccount]);
    expect(clearFolderFiles).toHaveBeenCalledWith(transport.accountId, id);
  });

  it('keeps checkpoints until the confirmed remote cleanup succeeds', async () => {
    const transport = new DemoTransport();
    const store = new MemoryCheckpoints();
    const own = checkpoint(transport.accountId);
    await store.put(own);
    const clearFolderFiles = vi.spyOn(store, 'clearFolderFiles');
    const remove = vi.fn().mockRejectedValue(new Error('offline'));
    vi.spyOn(transport, 'prepareDeletion').mockResolvedValue({
      counts: { files: 1, folders: 0, parts: 1 },
      remove,
    });
    const plan = await prepareStorageDeletion({ kind: 'drive' }, transport, store, signal());
    await expect(plan.run(signal(), noProgress)).rejects.toThrow('offline');
    expect(await store.list(transport.accountId)).toEqual([own]);
    expect(clearFolderFiles).not.toHaveBeenCalled();
  });

  it('includes corrupt local records in a full disk cleanup', async () => {
    const transport = new DemoTransport();
    const store = new MemoryCheckpoints();
    const id = crypto.randomUUID();
    const inspect = vi.spyOn(store, 'inspect').mockResolvedValue({ valid: [], corrupt: [{ id }] });
    const remove = vi.spyOn(store, 'remove');
    const plan = await prepareStorageDeletion({ kind: 'drive' }, transport, store, signal());
    await expect(plan.run(signal(), noProgress)).resolves.toMatchObject({ clearedCheckpoints: 1 });
    expect(inspect).toHaveBeenCalledWith(transport.accountId);
    expect(remove).toHaveBeenCalledWith(id);
  });
});
