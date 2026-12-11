import type { DBSchema, IDBPDatabase } from 'idb';
import { openDB } from 'idb';

import { BackupError } from '@/domain/errors';
import type { FolderFile } from '@/domain/folder-manifest';
import { folderFileSchema } from '@/domain/folder-manifest';
import type {
  Checkpoint,
  CheckpointInspection,
  CheckpointStore,
  FolderFileCheckpoint,
  FolderProgressScope,
} from '@/domain/ports';
import { checkpointSchema } from '@/domain/ports';

interface BackupDatabase extends DBSchema {
  uploads: {
    key: string;
    value: Checkpoint;
    indexes: { accountId: string };
  };
}

interface FolderProgressDatabase extends DBSchema {
  files: {
    key: [string, string, string];
    value: FolderFileCheckpoint;
  };
}

function folderFileRange(accountId: string, folderId?: string): IDBKeyRange {
  const prefix = folderId === undefined ? [accountId] : [accountId, folderId];
  // The next key component is a string. An array sorts after every string.
  return IDBKeyRange.bound(prefix, [...prefix, []], false, true);
}

export class IndexedDbCheckpoints implements CheckpointStore {
  private database: Promise<IDBPDatabase<BackupDatabase>> | undefined;
  private folderDatabase: Promise<IDBPDatabase<FolderProgressDatabase>> | undefined;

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

  private openFolderFiles(): Promise<IDBPDatabase<FolderProgressDatabase>> {
    this.folderDatabase ??= openDB<FolderProgressDatabase>('cloud-tg-folder-progress-v1', 1, {
      upgrade(database) {
        database.createObjectStore('files', { keyPath: ['accountId', 'folderId', 'file.path'] });
      },
    }).catch((error: unknown) => {
      this.folderDatabase = undefined;
      throw error;
    });
    return this.folderDatabase;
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

  public async listFolderFiles(scope: FolderProgressScope): Promise<readonly FolderFile[]> {
    const database = await this.openFolderFiles();
    const records = await database.getAll(
      'files',
      folderFileRange(scope.accountId, scope.folderId),
    );
    return records.flatMap((record) => {
      if (record.baseMessageId !== scope.baseMessageId) {
        return [];
      }
      const file = folderFileSchema.safeParse(record.file);
      return file.success && file.data.backup.folder?.id === scope.folderId ? [file.data] : [];
    });
  }

  public async putFolderFile(checkpoint: FolderFileCheckpoint): Promise<void> {
    const database = await this.openFolderFiles();
    await database.put('files', checkpoint);
  }

  public async clearFolderFiles(accountId: string, folderId?: string): Promise<void> {
    try {
      const database = await this.openFolderFiles();
      await database.delete('files', folderFileRange(accountId, folderId));
    } catch {
      throw new BackupError('STORAGE', 'Не удалось очистить сохранённый прогресс папки.');
    }
  }
}
