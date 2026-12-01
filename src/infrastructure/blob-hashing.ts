import { MEBIBYTE } from '@/domain/constants';
import { assertNotAborted, BackupError } from '@/domain/errors';
import type { BlobHasher } from '@/domain/hashing';
import { hashBlob } from '@/domain/hashing';

import type { BlobHashRequest, BlobHashResponse } from './blob-hash.worker';

// Small files and parts cost less to hash inline than to send to a worker.
const MAX_INLINE_HASH_SIZE = 4 * MEBIBYTE;

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export const hashBlobInBrowser: BlobHasher = async (blob, signal, onProgress) => {
  assertNotAborted(signal);
  if (blob.size <= MAX_INLINE_HASH_SIZE) {
    return hashBlob(blob, signal, onProgress);
  }

  // Browsers that block workers can still hash in a stream and process pause clicks.
  const hashInline = (): Promise<string> => hashBlob(blob, signal, onProgress, yieldToBrowser);
  let worker: Worker;
  try {
    worker = new Worker(new URL('./blob-hash.worker.ts', import.meta.url));
  } catch {
    return hashInline();
  }

  return new Promise<string>((resolve, reject) => {
    function cleanup(): void {
      signal.removeEventListener('abort', abort);
      worker.onmessage = null;
      worker.onmessageerror = null;
      worker.onerror = null;
      worker.terminate();
    }

    function fail(error: Error): void {
      cleanup();
      reject(error);
    }

    function abort(): void {
      fail(new BackupError('ABORTED', 'Операция приостановлена.'));
    }

    function retryInline(): void {
      cleanup();
      resolve(hashInline());
    }

    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = (event): void => {
      event.preventDefault();
      retryInline();
    };
    worker.onmessageerror = retryInline;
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
    } catch {
      retryInline();
    }
  });
};
