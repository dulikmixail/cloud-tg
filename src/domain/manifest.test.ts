import { describe, expect, it } from 'vitest';

import { DemoTransport, MemoryCheckpoints } from '@/infrastructure/demo';

import { MAX_MANIFEST_SIZE } from './constants';
import { parseManifest } from './manifest';
import { noProgress, signal } from './test-helpers';
import { uploadBackup } from './upload';

async function manifest(): Promise<ReturnType<typeof parseManifest>> {
  const transport = new DemoTransport();
  const entry = await uploadBackup(
    new File(['abcdef'], 'file.txt'),
    transport,
    new MemoryCheckpoints(),
    { signal: signal(), onProgress: noProgress, chunkSize: 4 },
  );
  return transport.loadManifest(entry, signal());
}

describe('untrusted manifest validation', () => {
  it('rejects invalid JSON and oversized descriptions before parsing', () => {
    expect(() => parseManifest('{')).toThrow();
    expect(() => parseManifest(' '.repeat(MAX_MANIFEST_SIZE + 1))).toThrow();
  });

  it.each(['../secret', 'C:\\secret', '.', '..', 'file\u0000.txt'])(
    'rejects unsafe file name %s',
    async (name) => {
      const valid = await manifest();
      expect(() => parseManifest(JSON.stringify({ ...valid, name }))).toThrow();
    },
  );

  it('rejects gaps, duplicate message IDs, incorrect sizes and future versions', async () => {
    const valid = await manifest();
    expect(() => parseManifest(JSON.stringify({ ...valid, size: 7 }))).toThrow();
    expect(() => parseManifest(JSON.stringify({ ...valid, version: 2 }))).toThrow();
    expect(() => parseManifest(JSON.stringify({ ...valid, unknown: 'field' }))).toThrow();
    expect(() =>
      parseManifest(JSON.stringify({ ...valid, parts: valid.parts.slice(1) })),
    ).toThrow();
    expect(() =>
      parseManifest(
        JSON.stringify({ ...valid, parts: valid.parts.map((part) => ({ ...part, messageId: 1 })) }),
      ),
    ).toThrow();
    expect(() =>
      parseManifest(JSON.stringify({ ...valid, parts: valid.parts.toReversed() })),
    ).toThrow();
    expect(() =>
      parseManifest(
        JSON.stringify({
          ...valid,
          parts: valid.parts.map((part) => ({ ...part, sha256: 'bad' })),
        }),
      ),
    ).toThrow();
  });
});
