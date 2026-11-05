import { describe, expect, it } from 'vitest';

import { MANIFEST_MARKER } from '@/domain/constants';
import type { Metadata } from '@/domain/manifest';

import { manifestCaption, parseCatalogCaption, parsePartCaption, partCaption } from './captions';

describe('Telegram catalog discovery', () => {
  const metadata: Metadata = {
    id: 'd356c499-1625-4bd7-84aa-78aa4d61922b',
    name: '文件'.repeat(127) + 'x',
    size: Number.MAX_SAFE_INTEGER,
    partCount: 4096,
    createdAt: '2026-11-05T12:00:00.000Z',
  };

  it('fits a maximum-length Unicode file name within the non-Premium caption limit', () => {
    const caption = manifestCaption(metadata);
    expect(new TextEncoder().encode(caption).byteLength).toBeLessThanOrEqual(1024);
    expect(parseCatalogCaption(caption, 42)).toEqual({ ...metadata, messageId: 42 });
  });

  it.each(['hello', `${MANIFEST_MARKER}\n{`, `${MANIFEST_MARKER}\n{"id":"wrong"}`])(
    'ignores unrelated or malformed messages',
    (text) => {
      expect(parseCatalogCaption(text, 42)).toBeUndefined();
    },
  );

  it('retains identity and hash for recovering a send interrupted before checkpoint persistence', () => {
    const info = { uploadId: metadata.id, index: 12, size: 44, sha256: 'a'.repeat(64) };
    expect(parsePartCaption(partCaption(info))).toEqual(info);
    expect(parsePartCaption('other')).toBeUndefined();
    expect(parsePartCaption('#cloudtg_part_v1\n{}')).toBeUndefined();
  });
});
