import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MEBIBYTE } from '@/domain/constants';

import { hashBlobInBrowser } from './blob-hashing';

const bytes = new Uint8Array(4 * MEBIBYTE + 1).fill(42);
const file = new Blob([bytes]);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('hashing when the browser blocks workers', () => {
  it.each(['construction', 'script loading'] as const)(
    'computes the same SHA-256 after a failure during %s',
    async (failure) => {
      const terminate = vi.fn();
      class BlockedWorker {
        public onerror: ((event: Event) => void) | null = null;
        public terminate = terminate;

        public constructor() {
          if (failure === 'construction') {
            throw new DOMException('Worker blocked', 'SecurityError');
          }
        }

        public postMessage(): void {
          queueMicrotask(() => this.onerror?.(new Event('error')));
        }
      }
      vi.stubGlobal('Worker', BlockedWorker);

      const onProgress = vi.fn();
      const digest = await hashBlobInBrowser(file, new AbortController().signal, onProgress);
      expect(digest).toBe(createHash('sha256').update(bytes).digest('hex'));
      expect(onProgress).toHaveBeenLastCalledWith(file.size);
      expect(terminate).toHaveBeenCalledTimes(failure === 'construction' ? 0 : 1);
    },
  );

  it('lets a pending pause run between chunks of an inline hash', async () => {
    vi.stubGlobal('Worker', undefined);
    const first = bytes.subarray(0, MEBIBYTE);
    const rest = bytes.subarray(MEBIBYTE);
    const blob = new Blob([first, rest]);
    vi.spyOn(blob, 'stream').mockReturnValue(
      new ReadableStream({
        start(stream): void {
          stream.enqueue(first);
          stream.enqueue(rest);
          stream.close();
        },
      }),
    );
    vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(101);
    const controller = new AbortController();
    const onProgress = vi.fn(() => {
      setTimeout(() => {
        controller.abort();
      }, 0);
    });
    await expect(hashBlobInBrowser(blob, controller.signal, onProgress)).rejects.toMatchObject({
      code: 'ABORTED',
    });
    expect(onProgress).toHaveBeenCalledExactlyOnceWith(first.byteLength);
  });
});
