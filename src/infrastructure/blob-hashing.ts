import { MEBIBYTE } from '@/domain/constants';
import { assertNotAborted, BackupError } from '@/domain/errors';
import type { BlobHasher } from '@/domain/hashing';
import { hashBlob } from '@/domain/hashing';

import type { BlobHashRequest, BlobHashResponse } from './blob-hash.worker';

// Avoid starting a worker for each small file in a folder.
const MAX_INLINE_HASH_SIZE = 4 * MEBIBYTE;

function workerError(): BackupError {
  return new BackupError(
    'BROWSER',
    'Не удалось запустить фоновую проверку файла. Обновите страницу и повторите копирование.',
  );
}

export const hashFolderData: BlobHasher = async (blob, signal, onProgress) => {
  assertNotAborted(signal);
  if (blob.size <= MAX_INLINE_HASH_SIZE) {
    return hashBlob(blob, signal, onProgress);
  }

  let worker: Worker;
  try {
    worker = new Worker(new URL('./blob-hash.worker.ts', import.meta.url));
  } catch {
    throw workerError();
  }

  return new Promise<string>((resolve, reject) => {
    function cleanup(): void {
      signal.removeEventListener('abort', abort);
      worker.terminate();
    }

    function fail(error: Error): void {
      cleanup();
      reject(error);
    }

    function abort(): void {
      fail(new BackupError('ABORTED', 'Операция приостановлена.'));
    }

    function onWorkerError(): void {
      fail(workerError());
    }

    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = onWorkerError;
    worker.onmessageerror = onWorkerError;
    worker.onmessage = ({ data }: MessageEvent<BlobHashResponse>): void => {
      switch (data.type) {
        case 'progress':
          onProgress?.(data.completedBytes);
          break;
        case 'done':
          cleanup();
          resolve(data.sha256);
          break;
        case 'read-error':
          fail(new Error('Could not read file data in the worker.'));
          break;
      }
    };

    try {
      const request: BlobHashRequest = { blob, reportProgress: onProgress !== undefined };
      worker.postMessage(request);
    } catch (error) {
      fail(error instanceof Error ? error : workerError());
    }
  });
};
