import { describe, expect, it, vi } from 'vitest';

import { fileCategory, fileExtension, filePreviewFormat } from '@/domain/file-formats';
import type { FolderFile } from '@/domain/folder-manifest';
import type { Part } from '@/domain/manifest';
import type { ByteRange } from '@/domain/ports';

import { readPreviewRange } from './file-preview';

const hash = 'a'.repeat(64);
const file: FolderFile = {
  path: 'video.mp4',
  sha256: hash,
  lastModified: 0,
  backup: {
    id: '2d150b28-d8db-4116-966b-422a20f298d3',
    name: 'video.mp4',
    size: 12,
    createdAt: '2026-11-30T00:00:00.000Z',
    partCount: 3,
    messageId: 4,
  },
  parts: [1, 2, 3].map((messageId, index) => ({ index, size: 4, messageId, sha256: hash })),
};

describe('ranges for video previews', () => {
  it('reads a span across part boundaries and skips earlier parts', async () => {
    const data = Uint8Array.from({ length: file.backup.size }, (_, index) => index);
    const downloadPart = vi.fn(function* (
      part: Part,
      _signal: AbortSignal,
      range: ByteRange | undefined,
    ): Generator<Uint8Array> {
      const offset = part.index * 4;
      yield data.slice(offset + (range?.start ?? 0), offset + (range?.end ?? 4));
    });
    const transport = {
      async *downloadPart(
        part: Part,
        signal: AbortSignal,
        range?: ByteRange,
      ): AsyncIterable<Uint8Array> {
        await Promise.resolve();
        yield* downloadPart(part, signal, range);
      },
    };
    const signal = new AbortController().signal;

    await expect(readPreviewRange(file, transport, { start: 5, end: 10 }, signal)).resolves.toEqual(
      new Uint8Array([5, 6, 7, 8, 9]),
    );
    expect(downloadPart.mock.calls).toEqual([
      [file.parts[1], signal, { start: 1, end: 4 }],
      [file.parts[2], signal, { start: 0, end: 2 }],
    ]);
  });
});

it('treats macOS metadata sidecars with image extensions as downloadable files', () => {
  expect(filePreviewFormat('Фото.png')).toMatchObject({ kind: 'image' });
  expect(filePreviewFormat('._Фото.png')).toBeUndefined();
});

it('uses the same image extensions in catalog filters and previews', () => {
  for (const name of ['photo.AVIF', 'scan.tiff', 'photo.HeIf', 'drawing.bmp']) {
    expect(fileCategory(fileExtension(name))).toBe('images');
    expect(filePreviewFormat(name)?.kind).toBe('image');
  }
  expect(fileCategory(fileExtension('png'))).toBe('other');
  expect(fileCategory(fileExtension('drawing.svg'))).toBe('images');
  expect(filePreviewFormat('drawing.svg')).toBeUndefined();
});
