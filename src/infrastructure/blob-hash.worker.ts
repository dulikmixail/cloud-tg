import { hashBlob } from '@/domain/hashing';

export interface BlobHashRequest {
  readonly blob: Blob;
  readonly reportProgress: boolean;
}

export type BlobHashResponse =
  | { readonly type: 'progress'; readonly completedBytes: number }
  | { readonly type: 'done'; readonly sha256: string }
  | { readonly type: 'read-error' };

function send(response: BlobHashResponse): void {
  self.postMessage(response);
}

self.addEventListener('message', ({ data }: MessageEvent<BlobHashRequest>): void => {
  const onProgress = data.reportProgress
    ? (completedBytes: number): void => {
        send({ type: 'progress', completedBytes });
      }
    : undefined;
  // The caller terminates this worker on pause, including while a disk read is pending.
  hashBlob(data.blob, new AbortController().signal, onProgress).then(
    (sha256) => {
      send({ type: 'done', sha256 });
    },
    () => {
      send({ type: 'read-error' });
    },
  );
});
