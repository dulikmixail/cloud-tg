import type { TelegramClient } from '@mtcute/web';
import { describe, expect, it, vi } from 'vitest';

import { FOLDER_MARKER, MAX_FOLDER_MANIFEST_SIZE } from '@/domain/constants';
import type { FolderManifest } from '@/domain/folder-manifest';
import { folderMetadata } from '@/domain/folder-manifest';
import type { Metadata, Part } from '@/domain/manifest';

import { folderCaption, manifestCaption, partCaption } from './captions';
import { TelegramTransport } from './transport';

const manifest: FolderManifest = {
  id: crypto.randomUUID(),
  name: 'Архив с диска',
  createdAt: '2026-11-22T12:00:00.000Z',
  format: 'cloud-tg-folder',
  version: 1,
  status: 'complete',
  directories: ['Empty'],
  files: [],
};

describe('Telegram folder backups', () => {
  it('publishes and reloads a versioned folder description in Saved Messages', async () => {
    const signal = new AbortController().signal;
    const bytes = new TextEncoder().encode(JSON.stringify(manifest));
    const caption = folderCaption(folderMetadata(manifest));
    const media = { type: 'document', fileSize: bytes.length };
    const client = {
      withParams: vi.fn().mockReturnThis(),
      uploadFile: vi
        .fn<(options: { file: File; abortSignal: AbortSignal }) => Promise<object>>()
        .mockResolvedValue({}),
      sendMedia: vi.fn().mockResolvedValue({ id: 25 }),
      getMessages: vi.fn().mockResolvedValue([{ id: 25, text: caption, media }]),
      downloadAsBuffer: vi.fn().mockResolvedValue(bytes),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');

    const entry = await transport.commitFolder(manifest, signal);
    const upload = client.uploadFile.mock.calls[0]?.[0];
    expect(upload?.abortSignal).toBe(signal);
    expect(upload?.file.name).toBe(`${manifest.id}.folder.cloudtg.json`);
    expect(JSON.parse((await upload?.file.text()) ?? 'null')).toEqual(manifest);
    expect(client.sendMedia).toHaveBeenCalledWith('me', expect.any(Object), { caption });
    expect(entry).toEqual({ ...folderMetadata(manifest), messageId: 25 });
    expect(await transport.loadFolderManifest(entry, signal)).toEqual(manifest);

    client.downloadAsBuffer.mockClear();
    client.getMessages.mockResolvedValueOnce([
      { id: 25, text: caption, media: { ...media, fileSize: MAX_FOLDER_MANIFEST_SIZE + 1 } },
    ]);
    await expect(transport.loadFolderManifest(entry, signal)).rejects.toMatchObject({
      code: 'INVALID_DATA',
    });
    expect(client.downloadAsBuffer).not.toHaveBeenCalled();
  });

  it('lists the latest complete snapshot of each folder ahead of incomplete entries', async () => {
    const metadata = folderMetadata(manifest);
    const draft = { ...metadata, fileCount: null };
    const other = { ...draft, id: crypto.randomUUID() };
    const media = { type: 'document' };
    const client = {
      withParams: vi.fn().mockReturnThis(),
      iterSearchMessages: vi.fn(async function* () {
        await Promise.resolve();
        yield { id: 4, text: folderCaption(draft), media };
        yield { id: 1, text: folderCaption(metadata), media };
        yield { id: 3, text: folderCaption(metadata), media };
        yield { id: 2, text: folderCaption(other), media };
        yield { id: 5, text: `${FOLDER_MARKER}\ninvalid`, media };
      }),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    expect(await transport.listFolders(new AbortController().signal)).toEqual([
      { ...metadata, messageId: 3 },
      { ...other, messageId: 2 },
    ]);
    expect(client.iterSearchMessages).toHaveBeenCalledWith({ chatId: 'me', query: FOLDER_MARKER });
  });

  it('verifies all references by message ID in bounded batches and rejects a replaced part', async () => {
    const metadata: Metadata = {
      id: crypto.randomUUID(),
      name: 'file.bin',
      size: 100,
      createdAt: manifest.createdAt,
      partCount: 100,
      folder: { id: manifest.id, key: '1'.repeat(64) },
    };
    const parts: Part[] = Array.from({ length: 100 }, (_value, index) => ({
      index,
      size: 1,
      sha256: '2'.repeat(64),
      messageId: index + 2,
    }));
    const backup = { ...metadata, messageId: 1 };
    const docs = new Map([
      [
        1,
        { id: 1, text: manifestCaption(metadata), media: { type: 'document', fileSize: 200 } },
      ] as const,
      ...parts.map(
        ({ messageId, ...part }) =>
          [
            messageId,
            {
              id: messageId,
              text: partCaption({
                ...part,
                uploadId: metadata.id,
                folderId: part.index % 2 === 0 ? manifest.id : undefined,
              }),
              media: { type: 'document', fileSize: part.size },
            },
          ] as const,
      ),
    ]);
    const client = {
      withParams: vi.fn().mockReturnThis(),
      getMessages: vi.fn((_chat: string, ids: number[]) =>
        Promise.resolve(ids.toReversed().map((id) => docs.get(id))),
      ),
    };
    const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
    const signal = new AbortController().signal;
    expect(await transport.availableBackups([{ backup, parts }], signal)).toEqual(new Set([1]));
    expect(client.getMessages).toHaveBeenCalledTimes(2);
    expect(client.getMessages).toHaveBeenNthCalledWith(2, 'me', [101]);
    docs.set(101, { id: 101, text: 'another file', media: { type: 'document', fileSize: 1 } });
    expect(await transport.availableBackups([{ backup, parts }], signal)).toEqual(new Set());
  });
});
