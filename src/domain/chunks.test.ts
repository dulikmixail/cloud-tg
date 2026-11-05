import { describe, expect, it } from 'vitest';

import { planChunks } from './chunks';
import { DEFAULT_CHUNK_SIZE, MAX_CHUNK_SIZE, MAX_PARTS, MEBIBYTE } from './constants';

describe('chunk planning', () => {
  it('plans a file larger than 2 GB without allocating its contents', () => {
    const size = 5 * 1024 * MEBIBYTE + 17;
    const chunks = planChunks(size, DEFAULT_CHUNK_SIZE);
    expect(chunks).toHaveLength(11);
    expect(chunks[0]).toEqual({
      index: 0,
      start: 0,
      end: DEFAULT_CHUNK_SIZE,
      size: DEFAULT_CHUNK_SIZE,
    });
    expect(chunks.at(-1)).toMatchObject({ size: 17, end: size });
    expect(chunks.reduce((sum, part) => sum + part.size, 0)).toBe(size);
    expect(chunks.every((part) => part.size <= MAX_CHUNK_SIZE)).toBe(true);
  });

  it('does not create an extra part at an exact boundary', () => {
    expect(planChunks(8, 4).map((part) => part.size)).toEqual([4, 4]);
  });

  it('represents empty files with no Telegram data messages', () => {
    expect(planChunks(0, 4)).toEqual([]);
  });

  it.each([-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid size %s',
    (size) => {
      expect(() => planChunks(size, 4)).toThrow();
    },
  );

  it.each([0, -1, 0.5, Infinity, MAX_CHUNK_SIZE + 1])('rejects invalid chunk size %s', (size) => {
    expect(() => planChunks(1, size)).toThrow();
  });

  it('enforces a bounded manifest even for valid large integers', () => {
    expect(() => planChunks(MAX_PARTS + 1, 1)).toThrow();
  });
});
