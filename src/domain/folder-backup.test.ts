import { describe, expect, it, vi } from 'vitest';

import { DemoTransport, MemoryCheckpoints } from '@/infrastructure/demo';

import type { FolderSource, FolderTarget } from './folder-backup';
import { backupFolder } from './folder-backup';
import type { FolderCatalogEntry, FolderManifest } from './folder-manifest';
import { folderManifestSchema } from './folder-manifest';
import { restoreBackup } from './restore';
import { noProgress, RecordingSink, signal } from './test-helpers';

function source(
  entries: ReadonlyArray<readonly [string, string]>,
  directories: string[] = [],
  lastModified = 42,
): FolderSource {
  return {
    directories,
    files: entries.map(([path, text]) => ({
      path,
      open: () =>
        Promise.resolve(new File([text], path.slice(path.lastIndexOf('/') + 1), { lastModified })),
    })),
  };
}

function fixture(): {
  readonly transport: DemoTransport;
  readonly store: MemoryCheckpoints;
  readonly target: FolderTarget;
  run(
    input: FolderSource,
    options?: Partial<Parameters<typeof backupFolder>[4]>,
  ): ReturnType<typeof backupFolder>;
  latest(): Promise<FolderCatalogEntry>;
  manifest(): Promise<FolderManifest>;
} {
  const transport = new DemoTransport();
  const store = new MemoryCheckpoints();
  const target = { id: crypto.randomUUID(), name: 'Файлы с SSD' };
  async function latest(): Promise<FolderCatalogEntry> {
    const entry = (await transport.listFolders(signal())).find((item) => item.id === target.id);
    if (!entry) {
      throw new Error('Expected a folder backup');
    }
    return entry;
  }
  return {
    transport,
    store,
    target,
    latest,
    async manifest(): Promise<FolderManifest> {
      return transport.loadFolderManifest(await latest(), signal());
    },
    run(input, options): ReturnType<typeof backupFolder> {
      return backupFolder(input, target, transport, store, {
        signal: signal(),
        chunkSize: 4,
        knownBackups: [],
        onFolder: noProgress,
        onFile: noProgress,
        onProgress: noProgress,
        onTransferProgress: noProgress,
        ...options,
      });
    },
  };
}

describe('folder backup', () => {
  it('keeps relative paths, empty folders and empty files in a restorable remote tree', async () => {
    const app = fixture();
    const input = source(
      [
        ['Фото/2026/notes.txt', '2026 data'],
        ['Документы/notes.txt', 'my notes'],
        ['empty.txt', ''],
      ],
      ['Фото/2026', 'Фото', 'Документы', 'Пустая'],
    );
    await expect(app.run(input)).resolves.toEqual({ uploaded: 3, reused: 0, saved: true });
    const entry = await app.latest();
    expect(entry).toMatchObject({ fileCount: 3, id: app.target.id });
    const manifest = await app.manifest();
    expect(manifest.status).toBe('complete');
    expect(manifest.directories).toEqual(['Документы', 'Пустая', 'Фото', 'Фото/2026']);
    expect(manifest.files.map((item) => item.path)).toEqual([
      'empty.txt',
      'Документы/notes.txt',
      'Фото/2026/notes.txt',
    ]);
    for (const file of manifest.files) {
      const description = await app.transport.loadManifest(file.backup, signal());
      const sink = new RecordingSink();
      await restoreBackup(description, app.transport, sink, {
        signal: signal(),
        onProgress: noProgress,
      });
      const original = await input.files.find(({ path }) => path === file.path)?.open();
      expect(await sink.text()).toBe(await original?.text());
    }
    const backup = manifest.files[0]?.backup;
    if (!backup) {
      throw new Error('Expected a file reference');
    }
    expect(() => app.transport.deleteBackup(backup, signal())).toThrow('Файл входит в бэкап папки');
  });

  it('sends neither files nor a new manifest when the folder has not changed', async () => {
    const app = fixture();
    await app.run(
      source(
        [
          ['sub/b.txt', 'b'],
          ['a.txt', 'a'],
        ],
        ['sub'],
      ),
    );
    const before = await app.latest();
    const upload = vi.spyOn(app.transport, 'uploadPart');
    const commit = vi.spyOn(app.transport, 'commitFolder');

    const result = await app.run(
      source(
        [
          ['a.txt', 'a'],
          ['sub/b.txt', 'b'],
        ],
        ['sub'],
      ),
    );

    expect(result).toEqual({ uploaded: 0, reused: 2, saved: false });
    expect(upload).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(await app.latest()).toEqual(before);
  });

  it('updates the snapshot for a new timestamp or empty directory without uploading file data', async () => {
    const app = fixture();
    const files = [['a.txt', 'a']] as const;
    await app.run(source(files));
    const upload = vi.spyOn(app.transport, 'uploadPart');

    await expect(app.run(source(files, [], 43))).resolves.toEqual({
      uploaded: 0,
      reused: 1,
      saved: true,
    });
    expect((await app.manifest()).files[0]?.lastModified).toBe(43);
    await expect(app.run(source(files, ['empty'], 43))).resolves.toEqual({
      uploaded: 0,
      reused: 1,
      saved: true,
    });
    expect((await app.manifest()).directories).toEqual(['empty']);
    expect(upload).not.toHaveBeenCalled();
  });

  it('detects content changes with the same size and timestamp and retains previous versions', async () => {
    const app = fixture();
    await app.run(
      source([
        ['a.txt', 'old'],
        ['b.txt', 'same'],
        ['removed.txt', 'keep'],
      ]),
    );
    const before = await app.latest();
    const manifest = await app.manifest();
    const checkAvailability = vi.spyOn(app.transport, 'availableBackups');

    await expect(
      app.run(
        source([
          ['a.txt', 'new'],
          ['b.txt', 'same'],
          ['c.txt', 'new'],
        ]),
      ),
    ).resolves.toEqual({ uploaded: 2, reused: 1, saved: true });

    expect(checkAvailability).toHaveBeenCalledOnce();
    expect(checkAvailability).toHaveBeenCalledWith(
      manifest.files.slice(0, 2),
      expect.any(AbortSignal),
    );
    const after = await app.manifest();
    expect(after.files.map((file) => file.path)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(after.files[0]?.backup.id).not.toBe(manifest.files[0]?.backup.id);
    expect(after.files[1]?.backup.id).toBe(manifest.files[1]?.backup.id);
    expect(await app.transport.listBackups(signal())).toHaveLength(5);
    expect(await app.transport.loadFolderManifest(before, signal())).toEqual(manifest);
  });

  it('preserves completed files and resumes a partial file after the first run stops', async () => {
    const app = fixture();
    const input = source([
      ['a.txt', 'a'],
      ['b.txt', '12345678'],
    ]);
    const controller = new AbortController();
    const original = app.transport.uploadPart.bind(app.transport);
    const upload = vi.spyOn(app.transport, 'uploadPart').mockImplementation(async (request) => {
      const part = await original(request);
      if (request.data.size === 4) {
        controller.abort();
      }
      return part;
    });
    await expect(app.run(input, { signal: controller.signal })).rejects.toMatchObject({
      code: 'ABORTED',
    });
    expect((await app.latest()).fileCount).toBeNull();
    expect(await app.transport.listBackups(signal())).toHaveLength(1);
    expect((await app.store.list('demo'))[0]?.parts).toHaveLength(1);
    upload.mockRestore();
    const resumed = vi.spyOn(app.transport, 'uploadPart');

    await expect(app.run(input)).resolves.toEqual({ uploaded: 1, reused: 1, saved: true });

    expect(resumed).toHaveBeenCalledTimes(1);
    expect(resumed).toHaveBeenCalledWith(expect.objectContaining({ index: 1 }));
    expect(await app.store.list('demo')).toHaveLength(0);
    expect((await app.latest()).fileCount).toBe(2);
  });

  it('keeps the last complete tree when an update fails halfway', async () => {
    const app = fixture();
    await app.run(source([['old.txt', 'old']]));
    const before = await app.latest();
    const failure = source([['first.txt', 'new']]);

    await expect(
      app.run({
        ...failure,
        files: [
          ...failure.files,
          {
            path: 'unreadable.txt',
            open: (): Promise<File> => Promise.reject(new Error('disk disconnected')),
          },
        ],
      }),
    ).rejects.toThrow('disk disconnected');

    expect(await app.latest()).toEqual(before);
    expect(await app.transport.listBackups(signal())).toHaveLength(2);
    await expect(
      app.run(
        source([
          ['first.txt', 'new'],
          ['old.txt', 'old'],
        ]),
      ),
    ).resolves.toEqual({ uploaded: 0, reused: 2, saved: true });
  });

  it('sends a replacement when a file part has disappeared from Telegram', async () => {
    const app = fixture();
    const input = source([
      ['a.txt', 'data'],
      ['b.txt', 'same'],
    ]);
    await app.run(input);
    const before = await app.manifest();
    const missingId = before.files[0]?.parts[0]?.messageId;
    const original = app.transport.hasPart.bind(app.transport);
    vi.spyOn(app.transport, 'hasPart').mockImplementation((messageId, request) =>
      messageId === missingId ? Promise.resolve(false) : original(messageId, request),
    );

    await expect(app.run(input)).resolves.toEqual({ uploaded: 1, reused: 1, saved: true });
    expect((await app.manifest()).files[0]?.backup.id).not.toBe(before.files[0]?.backup.id);
  });

  it('validates the tree before it can be used as a restore description', async () => {
    const app = fixture();
    await app.run(
      source([
        ['a.txt', 'a'],
        ['b.txt', 'b'],
      ]),
    );
    const manifest = await app.manifest();
    const [first, second] = manifest.files;
    expect(
      folderManifestSchema.safeParse({ ...manifest, directories: ['../outside'] }).success,
    ).toBe(false);
    expect(
      folderManifestSchema.safeParse({ ...manifest, directories: ['missing/child'] }).success,
    ).toBe(false);
    expect(folderManifestSchema.safeParse({ ...manifest, files: [first, first] }).success).toBe(
      false,
    );
    expect(
      folderManifestSchema.safeParse({
        ...manifest,
        files: [first, { ...second, parts: first?.parts }],
      }).success,
    ).toBe(false);
  });
});
