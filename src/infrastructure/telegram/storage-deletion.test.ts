import type { TelegramClient } from '@mtcute/web';
import { Long, tl } from '@mtcute/web';
import type { Mock } from 'vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_FOLDER_MANIFEST_SIZE } from '@/domain/constants';
import type { FolderManifest } from '@/domain/folder-manifest';
import { folderFileKey, folderMetadata, serializeFolderManifest } from '@/domain/folder-manifest';
import type { CatalogEntry, Metadata, Part } from '@/domain/manifest';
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

afterEach(() => {
  vi.useRealTimers();
});

function floodWait(seconds: number): tl.RpcError {
  return tl.RpcError.fromTl({
    _: 'mt_rpc_error',
    errorCode: 420,
    errorMessage: `FLOOD_WAIT_${String(seconds)}`,
  });
}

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

function folderWithFile(id: string, backup: CatalogEntry, parts: readonly Part[]): FolderManifest {
  return {
    ...emptyFolder(id),
    files: [{ backup, path: backup.name, sha256, lastModified: 1, parts }],
  };
}

function fixture(...initial: TestDocument[]): {
  readonly messages: Map<number, TestDocument>;
  readonly transport: TelegramTransport;
  readonly client: {
    readonly iterHistory: Mock;
    readonly getMessages: Mock<
      (chat: string, ids: readonly number[]) => Promise<Array<TestDocument | null>>
    >;
    readonly downloadAsBuffer: Mock;
    readonly deleteMessagesById: Mock<(chat: string, ids: readonly number[]) => Promise<void>>;
  };
} {
  const messages = new Map(initial.map((item) => [item.id, item]));
  const client = {
    withParams: vi.fn().mockReturnThis(),
    iterHistory: vi.fn(async function* (
      _chat: string,
      options?: { readonly minId?: number; readonly maxId?: number },
    ): AsyncIterable<TestDocument> {
      await Promise.resolve();
      yield* [...messages.values()].filter(
        ({ id }) => id > (options?.minId ?? 0) && id < (options?.maxId ?? Infinity),
      );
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

function duringSecondIdentityCheck(
  client: ReturnType<typeof fixture>['client'],
  action: () => void,
): void {
  const getMessages = client.getMessages.getMockImplementation();
  if (!getMessages) {
    throw new Error('Expected a getMessages implementation');
  }
  client.getMessages.mockImplementationOnce(getMessages).mockImplementationOnce((chat, ids) => {
    action();
    return getMessages(chat, ids);
  });
}

describe('Telegram storage deletion', () => {
  it('resumes history below the last message when preview hits a rate limit', async () => {
    vi.useFakeTimers();
    const first = fileManifest(2, metadata(crypto.randomUUID()));
    const older = fileManifest(1, metadata(crypto.randomUUID()));
    const { transport, client } = fixture(first, older);
    client.iterHistory.mockImplementationOnce(async function* (): AsyncIterable<TestDocument> {
      await Promise.resolve();
      yield first;
      throw floodWait(10);
    });
    const onWait = vi.fn();
    const preview = transport.prepareDeletion({ kind: 'drive' }, [], signal(), onWait);

    await vi.advanceTimersByTimeAsync(0);
    expect(onWait).toHaveBeenLastCalledWith(10);
    expect(client.iterHistory).toHaveBeenCalledExactlyOnceWith('me');
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(preview).resolves.toMatchObject({ counts: { files: 2, folders: 0, parts: 0 } });
    expect(client.iterHistory).toHaveBeenLastCalledWith('me', { maxId: 2 });
    expect(onWait).toHaveBeenLastCalledWith(undefined);
    expect(client.deleteMessagesById).not.toHaveBeenCalled();
  });

  it('waits out both rate limits during verification of a confirmed folder deletion', async () => {
    vi.useFakeTimers();
    const id = crypto.randomUUID();
    const file = metadata(crypto.randomUUID(), id);
    const { transport, client } = fixture(
      filePart(1, file.id, id),
      fileManifest(2, file),
      folderManifest(3, emptyFolder(id)),
    );
    const plan = await transport.prepareDeletion(
      { kind: 'folder', id, name: 'Архив' },
      [],
      signal(),
    );
    client.getMessages.mockRejectedValueOnce(floodWait(10)).mockRejectedValueOnce(floodWait(31));
    const onWait = vi.fn();
    const result = plan.remove(signal(), noProgress, onWait);

    await vi.advanceTimersByTimeAsync(9_000);
    expect(onWait).toHaveBeenLastCalledWith(1);
    expect(client.getMessages).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onWait).toHaveBeenLastCalledWith(31);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.deleteMessagesById).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(result).resolves.toMatchObject({ deleted: 3 });
    expect(client.deleteMessagesById.mock.calls).toEqual([
      ['me', [1]],
      ['me', [2]],
      ['me', [3]],
    ]);
  });

  it('retries only the rate-limited deletion batch and carries its progress forward', async () => {
    vi.useFakeTimers();
    const file = metadata(crypto.randomUUID());
    const { transport, client } = fixture(filePart(1, file.id), fileManifest(2, file));
    const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());
    const remove = client.deleteMessagesById.getMockImplementation();
    if (!remove) {
      throw new Error('Expected a delete implementation');
    }
    client.deleteMessagesById.mockImplementationOnce(remove).mockRejectedValueOnce(floodWait(10));
    const onDeleted = vi.fn();
    const onWait = vi.fn();
    const result = plan.remove(signal(), onDeleted, onWait);

    await vi.advanceTimersByTimeAsync(0);
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith(1);
    expect(onWait).toHaveBeenLastCalledWith(10);
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(result).resolves.toMatchObject({ deleted: 2 });
    expect(onDeleted.mock.calls).toEqual([[1], [2]]);
    expect(client.deleteMessagesById.mock.calls).toEqual([
      ['me', [1]],
      ['me', [2]],
      ['me', [2]],
    ]);
  });

  it('protects a new folder version created while a deletion request is rate-limited', async () => {
    vi.useFakeTimers();
    const id = crypto.randomUUID();
    const file = metadata(crypto.randomUUID(), id);
    const part: Part = { messageId: 1, index: 0, size: 1, sha256 };
    const { transport, client, messages } = fixture(
      filePart(1, file.id, id),
      fileManifest(2, file),
    );
    const plan = await transport.prepareDeletion(
      { kind: 'folder', id, name: 'Архив' },
      [],
      signal(),
    );
    client.deleteMessagesById.mockRejectedValueOnce(floodWait(10));
    const onDeleted = vi.fn();
    const result = expect(plan.remove(signal(), onDeleted)).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(client.deleteMessagesById).toHaveBeenCalledExactlyOnceWith('me', [1]);
    messages.set(3, folderManifest(3, folderWithFile(id, { ...file, messageId: 2 }, [part])));
    await vi.advanceTimersByTimeAsync(10_000);

    await result;
    expect(client.deleteMessagesById).toHaveBeenCalledTimes(1);
    expect(onDeleted).not.toHaveBeenCalled();
    expect([...messages.keys()]).toEqual([1, 2, 3]);
  });

  it('stops during the rate-limit wait without repeating the request', async () => {
    vi.useFakeTimers();
    const { transport, client } = fixture(fileManifest(1, metadata(crypto.randomUUID())));
    const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());
    client.getMessages.mockRejectedValueOnce(floodWait(31));
    const controller = new AbortController();
    const onWait = vi.fn();
    const result = expect(plan.remove(controller.signal, noProgress, onWait)).rejects.toMatchObject(
      {
        code: 'ABORTED',
      },
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(onWait).toHaveBeenLastCalledWith(31);
    controller.abort();
    await result;
    await vi.advanceTimersByTimeAsync(31_000);

    expect(onWait).toHaveBeenLastCalledWith(undefined);
    expect(client.getMessages).toHaveBeenCalledTimes(1);
    expect(client.deleteMessagesById).not.toHaveBeenCalled();
  });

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
      folderManifest(3, folderWithFile(id, { ...file, messageId: 10 }, [part])),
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
    const newFolderId = crypto.randomUUID();
    const newFile = metadata(crypto.randomUUID(), newFolderId);
    const newPart: Part = { messageId: 6, index: 0, size: 1, sha256 };
    const newDocuments = [
      filePart(6, newFile.id, newFolderId),
      fileManifest(7, newFile),
      folderManifest(8, folderWithFile(newFolderId, { ...newFile, messageId: 7 }, [newPart])),
    ];
    for (const item of newDocuments) {
      messages.set(item.id, item);
    }
    messages.delete(1); // Already deleted by the user after the preview.
    await expect(plan.remove(signal(), noProgress)).resolves.toEqual({
      deleted: 2,
      messageIds: [2, 1, 3],
    });
    expect(client.deleteMessagesById.mock.calls).toEqual([
      ['me', [2]],
      ['me', [3]],
    ]);
    expect(client.downloadAsBuffer).toHaveBeenCalledTimes(1);
    expect([...messages.values()]).toEqual([unrelated, ordinary, ...newDocuments]);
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

  it('protects an attachment replaced during the final history scan', async () => {
    const approved = fileManifest(1, metadata(crypto.randomUUID()));
    const { transport, client, messages } = fixture(approved);
    const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());
    const replacement = document(1, 'Личный файл', 'notes.txt');
    let scans = 0;
    client.iterHistory.mockImplementation(async function* (): AsyncIterable<TestDocument> {
      await Promise.resolve();
      if (++scans === 2) {
        messages.set(1, replacement);
      }
      yield* [];
    });

    await expect(plan.remove(signal(), noProgress)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(client.deleteMessagesById).not.toHaveBeenCalled();
    expect(messages.get(1)).toEqual(replacement);
  });

  it('protects an attachment replaced during deletion of an earlier batch', async () => {
    const file = metadata(crypto.randomUUID());
    const { transport, client, messages } = fixture(filePart(1, file.id), fileManifest(2, file));
    const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());
    const replacement = document(2, 'Личный файл', 'notes.txt');
    const remove = client.deleteMessagesById.getMockImplementation();
    if (!remove) {
      throw new Error('Expected a delete implementation');
    }
    client.deleteMessagesById.mockImplementationOnce(async (chat, ids) => {
      await remove(chat, ids);
      messages.set(2, replacement);
    });

    await expect(plan.remove(signal(), noProgress)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(client.deleteMessagesById).toHaveBeenCalledExactlyOnceWith('me', [1]);
    expect([...messages.values()]).toEqual([replacement]);
  });

  it.each(['before confirmation', 'during the second ID check'] as const)(
    'protects attachments during the download of a snapshot published %s',
    async (when) => {
      const file = metadata(crypto.randomUUID());
      const approved = fileManifest(2, file);
      const { transport, client, messages } = fixture(filePart(1, file.id), approved);
      const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());

      const folderId = crypto.randomUUID();
      const newFile = { ...metadata(crypto.randomUUID(), folderId), size: 0, partCount: 0 };
      const publish = (): void => {
        messages.set(3, fileManifest(3, newFile));
        messages.set(
          4,
          folderManifest(4, folderWithFile(folderId, { ...newFile, messageId: 3 }, [])),
        );
      };
      if (when === 'during the second ID check') {
        duringSecondIdentityCheck(client, publish);
      } else {
        publish();
      }
      const replacement = document(2, 'Личный файл', 'notes.txt');
      client.downloadAsBuffer.mockImplementationOnce((media: TestDocument['media']) => {
        messages.set(2, replacement);
        return Promise.resolve(media.bytes);
      });

      await expect(plan.remove(signal(), noProgress)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(client.deleteMessagesById).not.toHaveBeenCalled();
      expect(messages.get(2)).toEqual(replacement);
      expect(messages.has(1)).toBe(true);
    },
  );

  it.each(['folder', 'drive'] as const)(
    'protects a version that shares an approved part and appears during the second ID check of a %s plan',
    async (kind) => {
      const id = crypto.randomUUID();
      const file = metadata(crypto.randomUUID(), id);
      const part: Part = { messageId: 1, index: 0, size: 1, sha256 };
      const { transport, client, messages } = fixture(
        filePart(1, file.id, id),
        fileManifest(2, file),
      );
      const scope = kind === 'folder' ? { kind, id, name: 'Архив' } : { kind };
      const plan = await transport.prepareDeletion(scope, [], signal());
      const version = folderManifest(3, folderWithFile(id, { ...file, messageId: 2 }, [part]));
      duringSecondIdentityCheck(client, () => {
        messages.set(3, version);
      });

      await expect(plan.remove(signal(), noProgress)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(client.deleteMessagesById).not.toHaveBeenCalled();
      expect([...messages.keys()]).toEqual([1, 2, 3]);
    },
  );

  it('ignores new versions of other folders during targeted deletion', async () => {
    const id = crypto.randomUUID();
    const file = { ...metadata(crypto.randomUUID(), id), size: 0, partCount: 0 };
    const { transport, client, messages } = fixture(
      fileManifest(1, file),
      folderManifest(2, folderWithFile(id, { ...file, messageId: 1 }, [])),
    );
    const plan = await transport.prepareDeletion(
      { kind: 'folder', id, name: 'Архив' },
      [],
      signal(),
    );

    const otherId = crypto.randomUUID();
    const otherFile = { ...metadata(crypto.randomUUID(), otherId), size: 0, partCount: 0 };
    messages.set(3, fileManifest(3, otherFile));
    messages.set(4, folderManifest(4, folderWithFile(otherId, { ...otherFile, messageId: 3 }, [])));
    client.downloadAsBuffer.mockRejectedValue(new Error('network'));

    await expect(plan.remove(signal(), noProgress)).resolves.toMatchObject({ deleted: 2 });
    expect(client.downloadAsBuffer).not.toHaveBeenCalled();
    expect([...messages.keys()]).toEqual([3, 4]);
  });

  it('preserves oversized folder documents posted after the preview without downloading them', async () => {
    const id = crypto.randomUUID();
    const file = { ...metadata(crypto.randomUUID(), id), size: 0, partCount: 0 };
    const { transport, client, messages } = fixture(fileManifest(1, file));
    const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());
    const snapshot = folderWithFile(id, { ...file, messageId: 1 }, []);
    const oversized = document(
      2,
      folderCaption(folderMetadata(snapshot)),
      `${id}.folder.cloudtg.json`,
      MAX_FOLDER_MANIFEST_SIZE + 1,
    );
    messages.set(2, oversized);

    await expect(plan.remove(signal(), noProgress)).resolves.toMatchObject({ deleted: 1 });
    expect(client.downloadAsBuffer).not.toHaveBeenCalled();
    expect([...messages.values()]).toEqual([oversized]);
  });

  it('skips a new snapshot that disappears after reading history', async () => {
    const id = crypto.randomUUID();
    const file = { ...metadata(crypto.randomUUID(), id), size: 0, partCount: 0 };
    const { transport, client, messages } = fixture(fileManifest(1, file));
    const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());
    const snapshot = folderManifest(2, folderWithFile(id, { ...file, messageId: 1 }, []));
    messages.set(2, snapshot);
    client.iterHistory.mockImplementationOnce(async function* (): AsyncIterable<TestDocument> {
      await Promise.resolve();
      messages.delete(2);
      yield snapshot;
    });

    await expect(plan.remove(signal(), noProgress)).resolves.toMatchObject({ deleted: 1 });
    expect(client.deleteMessagesById).toHaveBeenCalledExactlyOnceWith('me', [1]);
    expect(messages.size).toBe(0);
  });

  it('cancels deletion when a new snapshot still exists but its contents cannot be read', async () => {
    const id = crypto.randomUUID();
    const file = { ...metadata(crypto.randomUUID(), id), size: 0, partCount: 0 };
    const { transport, client, messages } = fixture(fileManifest(1, file));
    const plan = await transport.prepareDeletion({ kind: 'drive' }, [], signal());
    messages.set(2, folderManifest(2, folderWithFile(id, { ...file, messageId: 1 }, [])));
    client.downloadAsBuffer.mockRejectedValueOnce(new Error('network'));

    await expect(plan.remove(signal(), noProgress)).rejects.toThrow('network');
    expect(client.deleteMessagesById).not.toHaveBeenCalled();
  });

  it.each(['folder', 'drive'] as const)(
    'rejects a stale %s plan when a new folder version uses an approved part',
    async (kind) => {
      const id = crypto.randomUUID();
      const file = metadata(crypto.randomUUID(), id);
      const part: Part = { messageId: 1, index: 0, size: 1, sha256 };
      const { transport, client, messages } = fixture(
        filePart(1, file.id, id),
        fileManifest(2, file),
        folderManifest(3, folderWithFile(id, { ...file, messageId: 2 }, [part])),
        document(4, 'Личный архив', 'archive.zip'),
      );
      const scope = kind === 'folder' ? { kind, id, name: 'Архив' } : { kind };
      const plan = await transport.prepareDeletion(scope, [], signal());
      messages.set(5, fileManifest(5, file));
      messages.set(6, folderManifest(6, folderWithFile(id, { ...file, messageId: 5 }, [part])));

      await expect(plan.remove(signal(), noProgress)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(client.iterHistory).toHaveBeenLastCalledWith('me', { minId: 4 });
      expect(client.deleteMessagesById).not.toHaveBeenCalled();
      expect([...messages.keys()]).toEqual([1, 2, 3, 4, 5, 6]);

      const refreshed = await transport.prepareDeletion(scope, [], signal());
      await expect(refreshed.remove(signal(), noProgress)).resolves.toMatchObject({ deleted: 5 });
      expect([...messages.keys()]).toEqual([4]);
    },
  );

  it('protects a reused file manifest even if the file has no parts', async () => {
    const id = crypto.randomUUID();
    const file = { ...metadata(crypto.randomUUID(), id), size: 0, partCount: 0 };
    const snapshot = folderWithFile(id, { ...file, messageId: 1 }, []);
    const { transport, client, messages } = fixture(
      fileManifest(1, file),
      folderManifest(2, snapshot),
    );
    const plan = await transport.prepareDeletion(
      { kind: 'folder', id, name: 'Архив' },
      [],
      signal(),
    );
    messages.set(3, folderManifest(3, snapshot));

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
