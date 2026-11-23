import { assertNotAborted, BackupError } from '@/domain/errors';
import { parentDirectoryPath } from '@/domain/folder-manifest';
import type { FolderDestination } from '@/domain/folder-restore';
import type { DownloadSink } from '@/domain/ports';

import { writableDownloadSink } from './download';

async function findFile(
  directory: FileSystemDirectoryHandle,
  name: string,
): Promise<FileSystemFileHandle | 'directory' | undefined> {
  try {
    return await directory.getFileHandle(name);
  } catch (error) {
    if (error instanceof DOMException) {
      if (error.name === 'NotFoundError') {
        return undefined;
      }
      if (error.name === 'TypeMismatchError') {
        return 'directory';
      }
    }
    throw error;
  }
}

function destinationError(path: string, error: unknown): BackupError {
  if (error instanceof BackupError) {
    return error;
  }
  return new BackupError(
    'BROWSER',
    `Не удалось записать «${path}». Проверьте подключение диска, доступ и свободное место.`,
  );
}

async function openNewFile(
  directory: FileSystemDirectoryHandle,
  name: string,
  path: string,
  signal: AbortSignal,
): Promise<DownloadSink> {
  const occupied = (): BackupError =>
    new BackupError('CONFLICT', 'Путь был занят во время восстановления.');
  if (await findFile(directory, name)) {
    throw occupied();
  }
  assertNotAborted(signal);
  let handle: FileSystemFileHandle;
  try {
    handle = await directory.getFileHandle(name, { create: true });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TypeMismatchError') {
      throw occupied();
    }
    throw error;
  }
  const placeholder = await handle.getFile();
  if (placeholder.size !== 0) {
    throw occupied();
  }

  async function isUnchanged(): Promise<boolean> {
    const current = await findFile(directory, name);
    if (!current || current === 'directory' || !(await handle.isSameEntry(current))) {
      return false;
    }
    const file = await current.getFile();
    return file.size === 0 && file.lastModified === placeholder.lastModified;
  }

  async function removePlaceholder(): Promise<void> {
    try {
      if (await isUnchanged()) {
        await directory.removeEntry(name);
      }
    } catch {
      // Cleanup can fail after the disk is unplugged or permissions are revoked.
    }
  }

  let sink: DownloadSink;
  try {
    assertNotAborted(signal);
    const options = { mode: 'exclusive', keepExistingData: false } as const;
    sink = writableDownloadSink(await handle.createWritable(options));
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NoModificationAllowedError') {
      throw occupied();
    }
    await removePlaceholder();
    throw error;
  }

  return {
    async write(bytes): Promise<void> {
      try {
        await sink.write(bytes);
      } catch (error) {
        throw destinationError(path, error);
      }
    },
    async close(): Promise<void> {
      try {
        if (!(await isUnchanged())) {
          throw occupied();
        }
        assertNotAborted(signal);
        await sink.close();
      } catch (error) {
        throw destinationError(path, error);
      }
    },
    async abort(): Promise<void> {
      await sink.abort().catch(() => undefined);
      await removePlaceholder();
    },
  };
}

export function folderDestination(root: FileSystemDirectoryHandle): FolderDestination {
  const directories = new Map([['', root]]);

  function location(path: string): { directory: FileSystemDirectoryHandle; name: string } {
    const directory = directories.get(parentDirectoryPath(path));
    if (!directory) {
      throw new BackupError('INVALID_DATA', `В манифесте отсутствует папка для «${path}».`);
    }
    return { directory, name: path.slice(path.lastIndexOf('/') + 1) };
  }

  return {
    async createDirectory(path): Promise<boolean> {
      const { directory, name } = location(path);
      try {
        directories.set(path, await directory.getDirectoryHandle(name, { create: true }));
        return true;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'TypeMismatchError') {
          return false;
        }
        throw destinationError(path, error);
      }
    },
    async readFile(path): Promise<File | 'directory' | undefined> {
      const { directory, name } = location(path);
      try {
        const handle = await findFile(directory, name);
        return handle === 'directory' ? handle : await handle?.getFile();
      } catch (error) {
        throw destinationError(path, error);
      }
    },
    async openFile(path, signal): Promise<DownloadSink> {
      const { directory, name } = location(path);
      try {
        return await openNewFile(directory, name, path, signal);
      } catch (error) {
        throw destinationError(path, error);
      }
    },
  };
}
