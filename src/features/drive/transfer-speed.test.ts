import { describe, expect, it } from 'vitest';

import type { TransferProgress } from '@/domain/ports';

import { TransferSpeed } from './transfer-speed';

function progress(
  completedBytes: number,
  stage: TransferProgress['stage'] = 'uploading',
  name = 'file.bin',
  part = 1,
): TransferProgress {
  return { stage, name, completedBytes, totalBytes: 1024 ** 3, part, partCount: 2 };
}

describe('transfer speed', () => {
  it.each(['uploading', 'downloading'] as const)('calculates bytes per second for %s', (stage) => {
    const speed = new TransferSpeed();
    speed.update(progress(0, stage), 0);
    speed.update(progress(1024 ** 2, stage), 1000);
    expect(speed.read(1000)).toBe(1024 ** 2);
  });

  it.each(['hashing', 'committing'] as const)(
    'does not report a transfer speed for %s',
    (stage) => {
      const speed = new TransferSpeed();
      speed.update(progress(0), 0);
      speed.update(progress(1024), 1000);
      speed.update(progress(1024, stage), 1500);
      expect(speed.read(2000)).toBeUndefined();
    },
  );

  it('excludes already uploaded bytes when resuming a later part', () => {
    const speed = new TransferSpeed();
    speed.update(progress(512 * 1024 ** 2, 'uploading', 'file.bin', 2), 0);
    speed.update(progress(514 * 1024 ** 2, 'uploading', 'file.bin', 2), 1000);
    expect(speed.read(1000)).toBe(2 * 1024 ** 2);
  });

  it('keeps a continuous download rate across part boundaries', () => {
    const speed = new TransferSpeed();
    speed.update(progress(0, 'downloading'), 0);
    speed.update(progress(1024, 'downloading'), 1000);
    speed.update(progress(1024, 'downloading', 'file.bin', 2), 1500);
    speed.update(progress(2048, 'downloading', 'file.bin', 2), 2000);
    expect(speed.read(2000)).toBe(1024);
  });

  it('drops to zero when no new bytes arrive', () => {
    const speed = new TransferSpeed();
    speed.update(progress(0), 0);
    speed.update(progress(1024), 1000);
    expect(speed.read(3000)).toBe(0);
  });

  it('uses recent samples instead of keeping an initial burst forever', () => {
    const speed = new TransferSpeed();
    speed.update(progress(0), 0);
    speed.update(progress(10_000), 1000);
    speed.update(progress(11_000), 2000);
    speed.update(progress(12_000), 3000);
    expect(speed.read(3000)).toBe(1000);
  });

  it('starts a new measurement for another file', () => {
    const speed = new TransferSpeed();
    speed.update(progress(0), 0);
    speed.update(progress(1024), 1000);
    speed.update(progress(0, 'uploading', 'other.bin'), 1500);
    speed.update(progress(2048, 'uploading', 'other.bin'), 2500);
    expect(speed.read(2500)).toBe(2048);
  });

  it('resets when the byte counter restarts and never reports a negative rate', () => {
    const speed = new TransferSpeed();
    speed.update(progress(2048), 0);
    speed.update(progress(0), 1000);
    expect(speed.read(1500)).toBe(0);
  });

  it('has no rate before time elapses or after the operation resets', () => {
    const speed = new TransferSpeed();
    speed.update(progress(0), 0);
    expect(speed.read(0)).toBeUndefined();
    speed.update(progress(1024), 1000);
    speed.reset();
    expect(speed.read(1500)).toBeUndefined();
  });
});
