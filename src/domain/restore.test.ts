import { describe, expect, it, vi } from 'vitest';

import { DemoTransport, MemoryCheckpoints } from '@/infrastructure/demo';

import { restoreBackup } from './restore';
import { noProgress, RecordingSink, signal } from './test-helpers';
import { uploadBackup } from './upload';

describe('restore integrity', () => {
  it.each(['corrupt', 'truncated', 'oversized'] as const)(
    'discards %s data and never commits the destination',
    async (failure) => {
      const transport = new DemoTransport();
      const entry = await uploadBackup(
        new File(['abcdef'], 'backup.txt'),
        transport,
        new MemoryCheckpoints(),
        { signal: signal(), onProgress: noProgress },
      );
      const manifest = await transport.loadManifest(entry, signal());
      const data =
        failure === 'corrupt' ? 'abcdeg' : failure === 'truncated' ? 'abc' : 'abcdefEXTRA';
      vi.spyOn(transport, 'downloadPart').mockImplementation(async function* () {
        yield await Promise.resolve(new TextEncoder().encode(data));
      });
      const sink = new RecordingSink();
      await expect(
        restoreBackup(manifest, transport, sink, { signal: signal(), onProgress: noProgress }),
      ).rejects.toThrow();
      expect(sink.closed).toBe(false);
      expect(sink.aborted).toBe(true);
      expect(sink.buffers).toHaveLength(0);
    },
  );

  it('aborts an incomplete destination on cancellation', async () => {
    const transport = new DemoTransport();
    const entry = await uploadBackup(
      new File(['abcdefgh'], 'backup.txt'),
      transport,
      new MemoryCheckpoints(),
      { signal: signal(), onProgress: noProgress, chunkSize: 4 },
    );
    const controller = new AbortController();
    const sink = new RecordingSink();
    await expect(
      restoreBackup(await transport.loadManifest(entry, signal()), transport, sink, {
        signal: controller.signal,
        onProgress() {
          controller.abort();
        },
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(sink.closed).toBe(false);
    expect(sink.aborted).toBe(true);
  });
});
