import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

import { assertNotAborted } from './errors';

export function hashText(text: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}

export async function hashBlob(
  blob: Blob,
  signal: AbortSignal,
  onProgress?: (completedBytes: number) => void,
): Promise<string> {
  assertNotAborted(signal);
  const hash = sha256.create();
  let completedBytes = 0;
  let lastReport = performance.now();
  const sink = new WritableStream<Uint8Array>({
    write(bytes): void {
      hash.update(bytes);
      if (onProgress) {
        completedBytes += bytes.byteLength;
        const now = performance.now();
        if (now - lastReport >= 100 || completedBytes === blob.size) {
          lastReport = now;
          onProgress(completedBytes);
        }
      }
    },
  });
  try {
    await blob.stream().pipeTo(sink, { signal });
  } finally {
    assertNotAborted(signal);
  }
  return bytesToHex(hash.digest());
}

export type BlobHasher = typeof hashBlob;

// Quick identity selects a checkpoint; every completed part is fully rehashed before reuse.
export async function fingerprintFile(file: File, signal: AbortSignal): Promise<string> {
  const sampleSize = 64 * 1024;
  const sample = new Blob([
    JSON.stringify([file.name, file.size, file.lastModified]),
    file.slice(0, sampleSize),
    file.slice(Math.max(0, file.size - sampleSize)),
  ]);
  return hashBlob(sample, signal);
}
