import { MEMORY_DOWNLOAD_LIMIT } from '@/domain/constants';
import { BackupError } from '@/domain/errors';
import type { DownloadSink } from '@/domain/ports';

declare global {
  interface Window {
    showSaveFilePicker?: (options: {
      readonly suggestedName: string;
      readonly id: string;
    }) => Promise<FileSystemFileHandle>;
  }
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}

export function writableDownloadSink(writable: FileSystemWritableFileStream): DownloadSink {
  return {
    write(bytes): Promise<void> {
      return writable.write(new Uint8Array(bytes));
    },
    close(): Promise<void> {
      return writable.close();
    },
    abort(): Promise<void> {
      return writable.abort();
    },
  };
}

/** Invoke from a click handler before awaiting any network request. */
export async function chooseDownloadSink(name: string, size: number): Promise<DownloadSink> {
  if (window.showSaveFilePicker) {
    const handle = await window.showSaveFilePicker({ suggestedName: name, id: 'cloud-tg-restore' });
    return writableDownloadSink(await handle.createWritable());
  }
  if (size > MEMORY_DOWNLOAD_LIMIT) {
    throw new BackupError(
      'BROWSER',
      'Для восстановления файлов больше 128 МиБ откройте Cloud TG в Chrome или Edge на компьютере.',
    );
  }
  const buffers: Array<Uint8Array<ArrayBuffer>> = [];
  let received = 0;
  return {
    write(bytes): Promise<void> {
      received += bytes.byteLength;
      if (received > MEMORY_DOWNLOAD_LIMIT || received > size) {
        throw new BackupError('LIMIT', 'Превышен допустимый размер скачивания в этом браузере.');
      }
      buffers.push(new Uint8Array(bytes));
      return Promise.resolve();
    },
    close(): Promise<void> {
      saveBlob(new Blob(buffers), name);
      buffers.length = 0;
      return Promise.resolve();
    },
    abort(): Promise<void> {
      buffers.length = 0;
      return Promise.resolve();
    },
  };
}
