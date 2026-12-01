import { describe, expect, it, vi } from 'vitest';

import { BackupError } from '@/domain/errors';
import { backupFolder } from '@/domain/folder-backup';
import type { FolderManifest } from '@/domain/folder-manifest';
import { restoreFolder } from '@/domain/folder-restore';
import { noProgress, signal } from '@/domain/test-helpers';

import { DemoTransport, MemoryCheckpoints } from './demo';
import { folderDestination } from './folder-destination';

class DiskFile {
  private contents: Blob;
  private modifiedAt = 1;

  public constructor(
    private readonly name: string,
    contents = '',
  ) {
    this.contents = new Blob([contents]);
  }

  public getFile(): Promise<File> {
    return Promise.resolve(new File([this.contents], this.name, { lastModified: this.modifiedAt }));
  }

  public isSameEntry(other: unknown): Promise<boolean> {
    return Promise.resolve(other === this);
  }

  public createWritable(): Promise<object> {
    const chunks: Array<Uint8Array<ArrayBuffer>> = [];
    return Promise.resolve({
      write(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
        chunks.push(bytes);
        return Promise.resolve();
      },
      close: (): Promise<void> => {
        this.contents = new Blob(chunks);
        this.modifiedAt += 1;
        return Promise.resolve();
      },
      abort(): Promise<void> {
        chunks.length = 0;
        return Promise.resolve();
      },
    });
  }
}

class DiskDirectory {
  public readonly children = new Map<string, DiskDirectory | DiskFile>();

  public getDirectoryHandle(
    name: string,
    options?: FileSystemGetDirectoryOptions,
  ): Promise<DiskDirectory> {
    const child = this.children.get(name);
    if (child instanceof DiskFile) {
      return Promise.reject(new DOMException(name, 'TypeMismatchError'));
    }
    if (child) {
      return Promise.resolve(child);
    }
    if (!options?.create) {
      return Promise.reject(new DOMException(name, 'NotFoundError'));
    }
    const created = new DiskDirectory();
    this.children.set(name, created);
    return Promise.resolve(created);
  }

  public getFileHandle(name: string, options?: FileSystemGetFileOptions): Promise<DiskFile> {
    const child = this.children.get(name);
    if (child instanceof DiskDirectory) {
      return Promise.reject(new DOMException(name, 'TypeMismatchError'));
    }
    if (child) {
      return Promise.resolve(child);
    }
    if (!options?.create) {
      return Promise.reject(new DOMException(name, 'NotFoundError'));
    }
    const created = new DiskFile(name);
    this.children.set(name, created);
    return Promise.resolve(created);
  }

  public removeEntry(name: string): Promise<void> {
    this.children.delete(name);
    return Promise.resolve();
  }
}

async function copy(
  files: ReadonlyArray<readonly [string, string]>,
  directories: readonly string[] = [],
): Promise<{ manifest: FolderManifest; transport: DemoTransport }> {
  const transport = new DemoTransport();
  const abortSignal = signal();
  await backupFolder(
    {
      directories,
      files: files.map(([path, content]) => ({
        path,
        open: (): Promise<File> =>
          Promise.resolve(new File([content], path.slice(path.lastIndexOf('/') + 1))),
      })),
    },
    { id: crypto.randomUUID(), name: 'SSD' },
    transport,
    new MemoryCheckpoints(),
    {
      signal: abortSignal,
      chunkSize: 4,
      knownBackups: [],
      onFile: noProgress,
      onFolder: noProgress,
      onProgress: noProgress,
      onTransferProgress: noProgress,
    },
  );
  const [entry] = await transport.listFolders(abortSignal);
  if (!entry) {
    throw new Error('Expected a folder entry');
  }
  return { manifest: await transport.loadFolderManifest(entry, abortSignal), transport };
}

function restoreOptions(): Parameters<typeof restoreFolder>[3] {
  return { signal: signal(), onProgress: noProgress, onTransferProgress: noProgress };
}

function destination(root: DiskDirectory): ReturnType<typeof folderDestination> {
  return folderDestination(root as unknown as FileSystemDirectoryHandle);
}

describe('restoring a folder to disk', () => {
  it('restores paths, multipart files and empty entries, and skips identical files on a retry', async () => {
    const { manifest, transport } = await copy(
      [
        ['Фото/2026/data.bin', 'abcdefghij'],
        ['data.bin', 'different'],
        ['zero.txt', ''],
      ],
      ['Фото', 'Фото/2026', 'Фото/Пустая'],
    );
    const root = new DiskDirectory();
    const target = destination(root);
    const unordered = { ...manifest, directories: manifest.directories.toReversed() };
    await expect(restoreFolder(unordered, transport, target, restoreOptions())).resolves.toEqual({
      status: 'finished',
      restored: 3,
      unchanged: 0,
      issues: [],
    });
    const contents = await Promise.all(
      manifest.files.map(async ({ path }): Promise<string> => {
        const file = await target.readFile(path);
        if (!(file instanceof File)) {
          throw new Error(`Missing restored file ${path}`);
        }
        return file.text();
      }),
    );
    expect(contents).toEqual(['different', '', 'abcdefghij']);
    const albums = await root.getDirectoryHandle('Фото');
    expect((await albums.getDirectoryHandle('Пустая')).children.size).toBe(0);

    const load = vi.spyOn(transport, 'loadManifest');
    const download = vi.spyOn(transport, 'downloadPart');
    await expect(
      restoreFolder(manifest, transport, destination(root), restoreOptions()),
    ).resolves.toEqual({
      status: 'finished',
      restored: 0,
      unchanged: 3,
      issues: [],
    });
    expect(load).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('preserves files with different content and file/directory conflicts while restoring other paths', async () => {
    const { manifest, transport } = await copy(
      [
        ['group/sub/a.txt', 'nested'],
        ['occupied.txt', 'cloud'],
        ['same-size.txt', 'ABCD'],
        ['valid.txt', 'usable'],
      ],
      ['group', 'group/sub'],
    );
    const root = new DiskDirectory();
    const conflict = new DiskFile('same-size.txt', 'WXYZ');
    root.children.set('same-size.txt', conflict);
    root.children.set('occupied.txt', new DiskDirectory());
    root.children.set('group', new DiskFile('group', 'local'));

    const result = await restoreFolder(manifest, transport, destination(root), restoreOptions());

    expect(result).toMatchObject({ restored: 1, unchanged: 0, status: 'finished' });
    expect(result.issues.map(({ path, kind }) => [path, kind])).toEqual([
      ['group', 'conflict'],
      ['group/sub/a.txt', 'conflict'],
      ['occupied.txt', 'conflict'],
      ['same-size.txt', 'conflict'],
    ]);
    expect(await (await conflict.getFile()).text()).toBe('WXYZ');
    expect(await (await (await root.getFileHandle('group')).getFile()).text()).toBe('local');
    expect(await (await (await root.getFileHandle('valid.txt')).getFile()).text()).toBe('usable');
  });

  it('pauses while waiting for an existing file to provide bytes for hashing', async () => {
    const { manifest, transport } = await copy([['a.txt', 'data']]);
    const target = destination(new DiskDirectory());
    const existing = new File(['data'], 'a.txt');
    const controller = new AbortController();
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        pull(): void {
          controller.abort();
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    vi.spyOn(existing, 'stream').mockReturnValue(stream);
    vi.spyOn(target, 'readFile').mockResolvedValue(existing);

    await expect(
      restoreFolder(manifest, transport, target, {
        ...restoreOptions(),
        signal: controller.signal,
      }),
    ).resolves.toMatchObject({ status: 'stopped', error: { code: 'ABORTED' }, unchanged: 0 });
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });

  it('removes its unfinished file on pause and resumes by checking the disk', async () => {
    const { manifest, transport } = await copy([
      ['a.txt', 'finished'],
      ['b.txt', 'second file'],
    ]);
    const root = new DiskDirectory();
    const controller = new AbortController();
    const first = await restoreFolder(manifest, transport, destination(root), {
      ...restoreOptions(),
      signal: controller.signal,
      onTransferProgress(progress) {
        if (progress.name === 'b.txt' && progress.completedBytes > 0) {
          controller.abort();
        }
      },
    });
    expect(first).toMatchObject({ status: 'stopped', error: { code: 'ABORTED' }, restored: 1 });
    expect([...root.children.keys()]).toEqual(['a.txt']);

    await expect(
      restoreFolder(manifest, transport, destination(root), restoreOptions()),
    ).resolves.toEqual({
      status: 'finished',
      restored: 1,
      unchanged: 1,
      issues: [],
    });
  });

  it('reports a missing Telegram part, discards its file and restores the rest', async () => {
    const { manifest, transport } = await copy([
      ['a.txt', 'missing'],
      ['b.txt', 'available'],
    ]);
    vi.spyOn(transport, 'downloadPart').mockImplementationOnce(() => {
      throw new BackupError('MISSING_PART', 'Часть удалена из Telegram.');
    });
    const root = new DiskDirectory();
    const result = await restoreFolder(manifest, transport, destination(root), restoreOptions());
    expect(result).toMatchObject({
      status: 'finished',
      restored: 1,
      issues: [{ path: 'a.txt', kind: 'error', message: 'Часть удалена из Telegram.' }],
    });
    expect([...root.children.keys()]).toEqual(['b.txt']);
  });

  it('rejects a whole-file hash mismatch even when all Telegram parts match', async () => {
    const { manifest, transport } = await copy([['a.txt', 'stored data']]);
    const wrongHash = {
      ...manifest,
      files: manifest.files.map((file) => ({ ...file, sha256: '0'.repeat(64) })),
    };
    const root = new DiskDirectory();
    const result = await restoreFolder(wrongHash, transport, destination(root), restoreOptions());
    expect(result).toMatchObject({
      status: 'finished',
      restored: 0,
      issues: [{ path: 'a.txt', kind: 'error' }],
    });
    expect(result.issues[0]?.message).toContain('SHA-256');
    expect(root.children.size).toBe(0);
  });

  it('preserves a destination replaced by another process before commit', async () => {
    const root = new DiskDirectory();
    const target = destination(root);
    const sink = await target.openFile('a.txt', signal());
    await sink.write(new TextEncoder().encode('cloud data'));
    const replacement = new DiskFile('a.txt', 'other app data');
    root.children.set('a.txt', replacement);

    await expect(sink.close()).rejects.toMatchObject({ code: 'CONFLICT' });
    await sink.abort();
    expect(root.children.get('a.txt')).toBe(replacement);
    expect(await (await replacement.getFile()).text()).toBe('other app data');
  });
});
