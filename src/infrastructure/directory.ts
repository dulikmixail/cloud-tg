import { assertNotAborted, BackupError, isAbort } from '@/domain/errors';
import type { FolderSource } from '@/domain/folder-backup';
import { relativePathSchema } from '@/domain/folder-manifest';
import { fileNameSchema } from '@/domain/manifest';

const MACOS_VOLUME_METADATA_DIRECTORIES = new Set([
  '.Spotlight-V100',
  '.TemporaryItems',
  '.Trashes',
  '.fseventsd',
]);

declare global {
  interface Window {
    showDirectoryPicker?: (options: {
      readonly id: string;
      readonly mode: 'read' | 'readwrite';
    }) => Promise<FileSystemDirectoryHandle>;
  }
}

export async function chooseDirectory(
  mode: 'read' | 'readwrite' = 'read',
): Promise<FileSystemDirectoryHandle | undefined> {
  if (!window.showDirectoryPicker) {
    throw new BackupError(
      'BROWSER',
      'Для работы с папками откройте Cloud TG в Chrome или Edge на компьютере.',
    );
  }
  try {
    return await window.showDirectoryPicker({
      id: mode === 'read' ? 'cloud-tg-backup-folder' : 'cloud-tg-restore-folder',
      mode,
    });
  } catch (error) {
    if (isAbort(error)) {
      return undefined;
    }
    throw new BackupError(
      'BROWSER',
      'Не удалось открыть папку. Выберите доступную папку на диске.',
    );
  }
}

export async function scanDirectory(
  directory: FileSystemDirectoryHandle,
  signal: AbortSignal,
): Promise<FolderSource> {
  if (!fileNameSchema.safeParse(directory.name).success) {
    throw new BackupError('INVALID_DATA', 'Выберите папку с данными внутри диска.');
  }
  const directories: string[] = [];
  const files: Array<FolderSource['files'][number]> = [];

  async function walk(handle: FileSystemDirectoryHandle, base: string): Promise<void> {
    assertNotAborted(signal);
    try {
      for await (const [name, child] of handle.entries()) {
        assertNotAborted(signal);
        if (!base && child.kind === 'directory' && MACOS_VOLUME_METADATA_DIRECTORIES.has(name)) {
          continue;
        }
        const path = base ? `${base}/${name}` : name;
        if (
          !fileNameSchema.safeParse(name).success ||
          !relativePathSchema.safeParse(path).success
        ) {
          throw new BackupError('INVALID_DATA', `Cloud TG не поддерживает путь «${path}».`);
        }
        if (child.kind === 'directory') {
          directories.push(path);
          await walk(child, path);
        } else {
          files.push({
            path,
            async open(): Promise<File> {
              try {
                return await child.getFile();
              } catch {
                throw new BackupError(
                  'BROWSER',
                  `Не удалось прочитать «${path}». Проверьте подключение диска и доступ к файлу.`,
                );
              }
            },
          });
        }
      }
    } catch (error) {
      assertNotAborted(signal);
      if (error instanceof BackupError) {
        throw error;
      }
      throw new BackupError(
        'BROWSER',
        `Не удалось прочитать папку «${base || handle.name}». Проверьте подключение диска и доступ к папке.`,
      );
    }
    assertNotAborted(signal);
  }

  await walk(directory, '');
  return { directories, files };
}
