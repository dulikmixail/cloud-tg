import type { TelegramClient } from '@mtcute/web';
import { describe, expect, it, vi } from 'vitest';

import type { Manifest } from '@/domain/manifest';
import { metadataFromManifest } from '@/domain/manifest';

import { manifestCaption, partCaption } from './captions';
import { TelegramTransport } from './transport';

const manifest: Manifest = {
  format: 'cloud-tg',
  version: 1,
  id: '2d150b28-d8db-4116-966b-422a20f298d3',
  name: 'file.txt',
  size: 8,
  mimeType: 'text/plain',
  lastModified: 0,
  createdAt: '2026-11-15T10:00:00.000Z',
  chunkSize: 4,
  parts: [
    { index: 0, size: 4, messageId: 10, sha256: 'a'.repeat(64) },
    { index: 1, size: 4, messageId: 11, sha256: 'b'.repeat(64) },
  ],
};

describe('Telegram backup deletion', () => {
  it('verifies every referenced part before deleting parts and manifest', async () => {
    const deleted: number[][] = [];
    const client = {
      withParams: vi.fn().mockReturnThis(),
      iterSearchMessages: vi.fn(async function* () {
        await Promise.resolve();
        yield {
          id: 13,
          text: manifestCaption(metadataFromManifest(manifest)),
          media: { type: 'document' },
        };
      }),
      getMessages: vi.fn((_chat: string, ids: number[]) =>
        Promise.resolve(
          ids.map((id) => {
            const part = manifest.parts.find((item) => item.messageId === id);
            return (
              part && {
                id: part.messageId,
                text: partCaption({
                  uploadId: manifest.id,
                  index: part.index,
                  size: part.size,
                  sha256: part.sha256,
                }),
                media: { type: 'document', fileSize: part.size },
              }
            );
          }),
        ),
      ),
      deleteMessagesById: vi.fn((_chat: string, ids: number[]) => {
        deleted.push(ids);
        return Promise.resolve();
      }),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    vi.spyOn(transport, 'loadManifest').mockResolvedValue(manifest);
    const entry = { ...metadataFromManifest(manifest), messageId: 12 };

    await transport.deleteBackup(entry, new AbortController().signal);

    expect(deleted).toEqual([
      [10, 11],
      [12, 13],
    ]);
    expect(client.getMessages).toHaveBeenCalledTimes(1);
  });

  it('does not delete anything if a part belongs to another backup', async () => {
    const client = {
      withParams: vi.fn().mockReturnThis(),
      iterSearchMessages: vi.fn(async function* () {
        await Promise.resolve();
        yield* [];
      }),
      getMessages: vi.fn((_chat: string, ids: number[]) =>
        Promise.resolve(
          ids.map((id) => ({
            id,
            text: partCaption({
              uploadId: '766c8aab-1de2-4dd4-9854-89c943ef8aee',
              index: 0,
              size: 4,
              sha256: 'a'.repeat(64),
            }),
            media: { type: 'document', fileSize: 4 },
          })),
        ),
      ),
      deleteMessagesById: vi.fn(),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    vi.spyOn(transport, 'loadManifest').mockResolvedValue(manifest);
    const entry = { ...metadataFromManifest(manifest), messageId: 12 };

    await expect(transport.deleteBackup(entry, new AbortController().signal)).rejects.toThrow(
      'Части копии не совпадают',
    );
    expect(client.deleteMessagesById).not.toHaveBeenCalled();
  });

  it('does not delete parts when another description of the same backup differs', async () => {
    const client = {
      withParams: vi.fn().mockReturnThis(),
      iterSearchMessages: vi.fn(async function* () {
        await Promise.resolve();
        yield {
          id: 13,
          text: manifestCaption(metadataFromManifest(manifest)),
          media: { type: 'document' },
        };
      }),
      getMessages: vi.fn(),
      deleteMessagesById: vi.fn(),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    vi.spyOn(transport, 'loadManifest').mockImplementation((entry) =>
      Promise.resolve(
        entry.messageId === 13 ? { ...manifest, parts: [...manifest.parts].reverse() } : manifest,
      ),
    );
    const entry = { ...metadataFromManifest(manifest), messageId: 12 };

    await expect(transport.deleteBackup(entry, new AbortController().signal)).rejects.toThrow(
      'Найдены разные описания',
    );
    expect(client.getMessages).not.toHaveBeenCalled();
    expect(client.deleteMessagesById).not.toHaveBeenCalled();
  });
});
