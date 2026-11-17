import type { DBSchema, IDBPDatabase } from 'idb';
import { openDB } from 'idb';

import { BackupError } from '@/domain/errors';
import type { Checkpoint, CheckpointInspection, CheckpointStore } from '@/domain/ports';
import { checkpointSchema } from '@/domain/ports';

interface BackupDatabase extends DBSchema {
  uploads: {
    key: string;
    value: Checkpoint;
    indexes: { accountId: string };
  };
}

export class IndexedDbCheckpoints implements CheckpointStore {
  private database: Promise<IDBPDatabase<BackupDatabase>> | undefined;

  private open(): Promise<IDBPDatabase<BackupDatabase>> {
    this.database ??= openDB<BackupDatabase>('cloud-tg-backups-v1', 1, {
      upgrade(database) {
        database
          .createObjectStore('uploads', { keyPath: 'id' })
          .createIndex('accountId', 'accountId');
      },
    }).catch((error: unknown) => {
      this.database = undefined;
      throw error;
    });
    return this.database;
  }

  public async list(accountId: string): Promise<readonly Checkpoint[]> {
    return (await this.inspect(accountId)).valid;
  }

  public async inspect(accountId: string): Promise<CheckpointInspection> {
    try {
      const database = await this.open();
      const valid: Checkpoint[] = [];
      const corrupt: Array<{ id: string }> = [];
      let cursor = await database
        .transaction('uploads')
        .store.index('accountId')
        .openCursor(accountId);
      while (cursor) {
        const result = checkpointSchema.safeParse(cursor.value);
        if (result.success && result.data.id === cursor.primaryKey) {
          valid.push(result.data);
        } else {
          corrupt.push({ id: cursor.primaryKey });
        }
        cursor = await cursor.continue();
      }
      return { valid, corrupt };
    } catch {
      throw new BackupError('STORAGE', 'Не удалось прочитать незавершённые загрузки из браузера.');
    }
  }

  public async put(checkpoint: Checkpoint): Promise<void> {
    try {
      const database = await this.open();
      await database.put('uploads', checkpointSchema.parse(checkpoint));
    } catch {
      throw new BackupError(
        'STORAGE',
        'Браузер не сохранил прогресс. Проверьте доступность IndexedDB и свободное место.',
      );
    }
  }

  public async remove(id: string): Promise<void> {
    try {
      const database = await this.open();
      await database.delete('uploads', id);
    } catch {
      throw new BackupError('STORAGE', 'Не удалось обновить сохранённый прогресс в браузере.');
    }
  }
}
