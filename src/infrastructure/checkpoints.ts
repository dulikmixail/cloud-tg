import type { DBSchema, IDBPDatabase } from 'idb';
import { openDB } from 'idb';

import { BackupError } from '@/domain/errors';
import type { Checkpoint, CheckpointStore } from '@/domain/ports';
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
    try {
      const database = await this.open();
      const records = await database.getAllFromIndex('uploads', 'accountId', accountId);
      return records.map((record) => checkpointSchema.parse(record));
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
