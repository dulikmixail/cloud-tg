import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

import { assertNotAborted } from './errors';

export function hashText(text: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}

export async function hashBlob(blob: Blob, signal: AbortSignal): Promise<string> {
  const hash = sha256.create();
  const reader = blob.stream().getReader();
  try {
    for (;;) {
      assertNotAborted(signal);
      const result = await reader.read();
      if (result.done) {
        break;
      }
      hash.update(result.value);
    }
    assertNotAborted(signal);
    return bytesToHex(hash.digest());
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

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
