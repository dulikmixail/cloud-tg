import { tl } from '@mtcute/web';

import { assertNotAborted, BackupError } from '@/domain/errors';
import type { DeletionWait } from '@/domain/storage-deletion';

const MAX_FLOOD_RETRIES = 3;

export type TelegramRequest = <T>(
  run: () => Promise<T>,
  beforeRetry?: () => Promise<void>,
) => Promise<T>;

function waitForTelegram(
  seconds: number,
  signal: AbortSignal,
  onWait: DeletionWait | undefined,
): Promise<void> {
  assertNotAborted(signal);
  const deadline = performance.now() + seconds * 1000;
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const abort = (): void => {
      clearTimeout(timer);
      reject(new BackupError('ABORTED', 'Операция приостановлена.'));
    };
    function tick(): void {
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        signal.removeEventListener('abort', abort);
        resolve();
        return;
      }
      timer = setTimeout(tick, Math.min(remaining, 1000));
      onWait?.(Math.ceil(remaining / 1000));
    }
    signal.addEventListener('abort', abort, { once: true });
    tick();
  });
}

export function withFloodWait(signal: AbortSignal, onWait?: DeletionWait): TelegramRequest {
  return async <T>(run: () => Promise<T>, beforeRetry?: () => Promise<void>): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      assertNotAborted(signal);
      try {
        return await run();
      } catch (error) {
        assertNotAborted(signal);
        if (
          attempt >= MAX_FLOOD_RETRIES ||
          !(
            tl.RpcError.is(error, 'FLOOD_WAIT_%d') || tl.RpcError.is(error, 'FLOOD_PREMIUM_WAIT_%d')
          ) ||
          !Number.isSafeInteger(error.seconds)
        ) {
          throw error;
        }
        try {
          await waitForTelegram(Math.max(1, error.seconds), signal, onWait);
        } finally {
          onWait?.(undefined);
        }
        await beforeRetry?.();
      }
    }
  };
}
