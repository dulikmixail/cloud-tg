import type { TelegramClient } from '@mtcute/web';
import { Long } from '@mtcute/web';
import type { Mock } from 'vitest';
import { describe, expect, it, vi } from 'vitest';

import type { FolderManifest } from '@/domain/folder-manifest';
import { folderFileKey, folderMetadata, serializeFolderManifest } from '@/domain/folder-manifest';
import type { Metadata, Part } from '@/domain/manifest';
import { noProgress, signal } from '@/domain/test-helpers';

import { folderCaption, manifestCaption, partCaption, partDocumentName } from './captions';
import { TelegramTransport } from './transport';

interface TestDocument {
  readonly id: number;
  readonly text: string;
  readonly media: {
    readonly type: 'document';
    readonly fileName: string;
    readonly fileSize: number;
    readonly raw: { readonly id: Long };
    readonly bytes: Uint8Array;
  };
}
const createdAt = '2026-11-23T12:00:00.000Z';
const sha256 = 'a'.repeat(64);

function document(id: number, text: string, fileName: string, size = 1, body = ''): TestDocument {
  const bytes = new TextEncoder().encode(body);
  return {
    id,
    text,
    media: {
      type: 'document',
      fileName,
      fileSize: body ? bytes.length : size,
      raw: { id: Long.fromNumber(id) },
      bytes,
    },
  };
}

function filePart(id: number, uploadId: string, folderId?: string): TestDocument {
  return document(
    id,
    partCaption({ uploadId, folderId, index: 0, size: 1, sha256 }),
    partDocumentName(uploadId, 0),
  );
}

function fileManifest(id: number, metadata: Metadata): TestDocument {
  return document(id, manifestCaption(metadata), `${metadata.id}.cloudtg.json`);
}

function folderManifest(id: number, manifest: FolderManifest): TestDocument {
  return document(
    id,
    folderCaption(folderMetadata(manifest)),
    `${manifest.id}.folder.cloudtg.json`,
    1,
    serializeFolderManifest(manifest),
  );
}

function emptyFolder(id: string, status: FolderManifest['status'] = 'complete'): FolderManifest {
  return {
    id,
    name: 'Архив',
    createdAt,
    status,
    format: 'cloud-tg-folder',
    version: 1,
    directories: [],
    files: [],
  };
}

function metadata(id: string, folderId?: string): Metadata {
  return {
    id,
    name: 'a.txt',
    createdAt,
    size: 1,
    partCount: 1,
    ...(folderId
      ? { folder: { id: folderId, key: folderFileKey(folderId, 'a.txt', sha256) } }
      : {}),
  };
}

function fixture(...initial: TestDocument[]): {
  readonly messages: Map<number, TestDocument>;
  readonly transport: TelegramTransport;
  readonly client: {
    readonly iterHistory: Mock;
    readonly downloadAsBuffer: Mock;
    readonly deleteMessagesById: Mock<(chat: string, ids: readonly number[]) => Promise<void>>;
  };
} {
  const messages = new Map(initial.map((item) => [item.id, item]));
  const client = {
    withParams: vi.fn().mockReturnThis(),
    iterHistory: vi.fn(async function* (): AsyncIterable<TestDocument> {
      await Promise.resolve();
      yield* messages.values();
    }),
    getMessages: vi.fn((_chat: string, ids: readonly number[]) =>
      Promise.resolve(ids.toReversed().map((id) => messages.get(id) ?? null)),
    ),
    downloadAsBuffer: vi.fn((media: TestDocument['media']) => Promise.resolve(media.bytes)),
    deleteMessagesById: vi.fn((_chat: string, ids: readonly number[]) => {
      for (const id of ids) {
        messages.delete(id);
      }
      return Promise.resolve();
    }),
  };
  const transport = new TelegramTransport(client as unknown as TelegramClient, 'account');
  return { messages, transport, client };
}

describe('Telegram storage deletion', () => {
  it('previews and deletes a document when the encoded file ID is unavailable', async () => {
    const file = fileManifest(1, metadata(crypto.randomUUID()));
    const media = {
      ...file.media,
      get uniqueFileId(): string {
        throw new TypeError('Unknown encoding: base64url');
      },
    };
    const { transport, messages } = fixture({ ...file, media });

    const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());
    expect(plan.counts).toEqual({ parts: 0, files: 1, folders: 0 });
    await expect(plan.remove(signal(), noProgress)).resolves.toEqual({
      deleted: 1,
      messageIds: [1],
    });
    expect(messages.size).toBe(0);
  });

  it('removes every version, draft and interrupted part belonging to the selected folder', async () => {
    const id = crypto.randomUUID();
    const other = crypto.randomUUID();
    const first = metadata(crypto.randomUUID(), id);
    const second = metadata(crypto.randomUUID(), id);
    const unrelated = metadata(crypto.randomUUID(), other);
    const { transport, client, messages } = fixture(
      filePart(1, first.id),
      fileManifest(2, first),
      filePart(3, second.id, id),
      fileManifest(4, second),
      folderManifest(5, emptyFolder(id, 'draft')),
      folderManifest(6, emptyFolder(id)),
      folderManifest(7, emptyFolder(id)),
      filePart(8, crypto.randomUUID(), id),
      filePart(9, unrelated.id, other),
      fileManifest(10, unrelated),
      folderManifest(11, emptyFolder(other)),
    );

    const plan = await transport.prepareDeletion(
      { kind: 'folder', id, name: 'Архив' },
      [],
      signal(),
    );
    expect(plan.counts).toEqual({ parts: 3, files: 2, folders: 3 });
    expect(client.deleteMessagesById).not.toHaveBeenCalled();
    expect(client.iterHistory).toHaveBeenCalledWith('me');

    await expect(plan.remove(signal(), noProgress)).resolves.toMatchObject({ deleted: 8 });
    expect(client.deleteMessagesById.mock.calls).toEqual([
      ['me', [1, 3, 8]],
      ['me', [2, 4]],
      ['me', [5, 6, 7]],
    ]);
    expect([...messages.keys()]).toEqual([9, 10, 11]);
    expect(client.downloadAsBuffer).not.toHaveBeenCalled();
  });

  it('attributes a legacy part through a folder snapshot after the file manifest was removed', async () => {
    const id = crypto.randomUUID();
    const file = metadata(crypto.randomUUID(), id);
    const part: Part = { messageId: 1, index: 0, size: 1, sha256 };
    const personal = filePart(4, crypto.randomUUID());
    const { transport, messages } = fixture(
      filePart(1, file.id),
      filePart(2, file.id),
      folderManifest(3, {
        ...emptyFolder(id),
        files: [
          {
            backup: { ...file, messageId: 10 },
            path: file.name,
            sha256,
            lastModified: 1,
            parts: [part],
          },
        ],
      }),
      personal,
    );
    const plan = await transport.prepareDeletion(
      { kind: 'folder', id, name: 'Архив' },
      [],
      signal(),
    );
    expect(plan.counts).toEqual({ parts: 2, files: 0, folders: 1 });
    await plan.remove(signal(), noProgress);
    expect([...messages.values()]).toEqual([personal]);
  });

  it('rejects conflicting owners before planning folder deletion', async () => {
    const id = crypto.randomUUID();
    const unrelated = metadata(crypto.randomUUID());
    const { transport, client } = fixture(
      fileManifest(1, unrelated),
      filePart(2, unrelated.id, id),
    );
    await expect(
      transport.prepareDeletion({ kind: 'folder', id, name: 'Архив' }, [], signal()),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(client.deleteMessagesById).not.toHaveBeenCalled();
  });

  it('clears all app documents including orphaned parts and preserves personal and new messages', async () => {
    const file = metadata(crypto.randomUUID());
    const unrelated = document(4, manifestCaption(file), 'личный-файл.json');
    const ordinary = document(5, 'Личный архив', 'archive.zip');
    const { transport, client, messages } = fixture(
      fileManifest(1, file),
      filePart(2, crypto.randomUUID()),
      folderManifest(3, emptyFolder(crypto.randomUUID(), 'draft')),
      unrelated,
      ordinary,
    );

    const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());
    const newPart = filePart(6, crypto.randomUUID());
    messages.set(6, newPart);
    messages.delete(1); // Already deleted by the user after the preview.
    await expect(plan.remove(signal(), noProgress)).resolves.toEqual({
      deleted: 2,
      messageIds: [2, 1, 3],
    });
    expect(client.deleteMessagesById.mock.calls).toEqual([
      ['me', [2]],
      ['me', [3]],
    ]);
    expect([...messages.values()]).toEqual([unrelated, ordinary, newPart]);
  });

  it('cancels the entire operation when a confirmed document was replaced', async () => {
    const file = metadata(crypto.randomUUID());
    const message = fileManifest(1, file);
    const original = {
      ...message,
      media: { ...message.media, raw: { id: Long.fromString('9007199254740992') } },
    };
    const { transport, client, messages } = fixture(original, filePart(2, file.id));
    const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());
    messages.set(1, {
      ...original,
      media: { ...original.media, raw: { id: Long.fromString('9007199254740993') } },
    });
    await expect(plan.remove(signal(), noProgress)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(client.deleteMessagesById).not.toHaveBeenCalled();
  });

  it('continues a partial deletion from a fresh preview and keeps descriptions until their parts are gone', async () => {
    const id = crypto.randomUUID();
    const file = metadata(crypto.randomUUID(), id);
    const { transport, client, messages } = fixture(
      filePart(1, file.id),
      fileManifest(2, file),
      folderManifest(3, emptyFolder(id)),
    );
    const scope = { kind: 'folder', id, name: 'Архив' } as const;
    const plan = await transport.prepareDeletion(scope, [], signal());
    const original = client.deleteMessagesById.getMockImplementation();
    if (!original) {
      throw new Error('Expected a delete implementation');
    }
    client.deleteMessagesById.mockImplementation((_chat, ids) =>
      ids.includes(2) ? Promise.reject(new Error('network')) : original(_chat, ids),
    );

    await expect(plan.remove(signal(), noProgress)).rejects.toThrow('network');
    expect([...messages.keys()]).toEqual([2, 3]);
    client.deleteMessagesById.mockImplementation(original);
    const retry = await transport.prepareDeletion(scope, [], signal());
    expect(retry.counts).toEqual({ parts: 0, files: 1, folders: 1 });
    await expect(retry.remove(signal(), noProgress)).resolves.toMatchObject({ deleted: 2 });
    expect(messages.size).toBe(0);
  });
});
