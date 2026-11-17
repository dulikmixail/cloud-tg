import 'fake-indexeddb/auto';

import { openDB } from 'idb';
import { describe, expect, it, vi } from 'vitest';

import { checkpointSchema } from '@/domain/ports';

import { IndexedDbCheckpoints } from './checkpoints';

describe('durable checkpoints', () => {
  it('survives a new store instance, isolates accounts and removes only the chosen record', async () => {
    const checkpoint = checkpointSchema.parse({
      id: crypto.randomUUID(),
      accountId: 'account-a',
      name: 'backup.txt',
      size: 10,
      mimeType: 'text/plain',
      lastModified: 42,
      fingerprint: 'f'.repeat(64),
      chunkSize: 4,
      createdAt: new Date().toISOString(),
      parts: [],
    });
    const first = new IndexedDbCheckpoints();
    await first.put(checkpoint);
    const restored = new IndexedDbCheckpoints();
    expect(await restored.list('account-a')).toEqual([checkpoint]);
    expect(await restored.list('account-b')).toEqual([]);
    await restored.remove(checkpoint.id);
    expect(await first.list('account-a')).toEqual([]);
  });

  it('reports an unavailable browser database instead of pretending progress was saved', async () => {
    const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('unavailable');
    });
    try {
      await expect(new IndexedDbCheckpoints().list('account-a')).rejects.toMatchObject({
        code: 'STORAGE',
      });
    } finally {
      open.mockRestore();
    }
  });

  it('keeps valid checkpoints and identifies damaged records for only the selected account', async () => {
    const valid = checkpointSchema.parse({
      id: crypto.randomUUID(),
      accountId: 'account-a',
      name: 'valid.txt',
      size: 10,
      mimeType: 'text/plain',
      lastModified: 42,
      fingerprint: 'f'.repeat(64),
      chunkSize: 4,
      createdAt: new Date().toISOString(),
      parts: [],
    });
    const damagedId = crypto.randomUUID();
    const otherId = crypto.randomUUID();
    const store = new IndexedDbCheckpoints();
    await store.put(valid);
    const database = await openDB('cloud-tg-backups-v1', 1);
    await database.put('uploads', { id: damagedId, accountId: 'account-a', name: 'broken.txt' });
    await database.put('uploads', { id: otherId, accountId: 'account-b', name: 'other.txt' });
    database.close();

    expect(await store.list('account-a')).toEqual([valid]);
    expect(await store.inspect('account-a')).toEqual({
      valid: [valid],
      corrupt: [{ id: damagedId }],
    });
    expect(await store.inspect('account-b')).toEqual({ valid: [], corrupt: [{ id: otherId }] });
    await store.remove(damagedId);
    expect(await store.inspect('account-a')).toEqual({ valid: [valid], corrupt: [] });
  });
});
