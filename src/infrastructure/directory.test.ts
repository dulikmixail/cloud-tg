import { afterEach, describe, expect, it, vi } from 'vitest';

import { chooseDirectory, scanDirectory } from './directory';

afterEach(() => {
  vi.unstubAllGlobals();
});

function directory(
  name: string,
  children: ReadonlyArray<readonly [string, object]> = [],
): FileSystemDirectoryHandle {
  return {
    name,
    kind: 'directory',
    async *entries() {
      await Promise.resolve();
      yield* children;
    },
  } as unknown as FileSystemDirectoryHandle;
}

describe('local folder picker', () => {
  it('asks for read access and treats picker cancellation as a dismissal', async () => {
    const root = directory('backup');
    const picker = vi
      .fn()
      .mockResolvedValueOnce(root)
      .mockRejectedValueOnce(new DOMException('Canceled', 'AbortError'));
    vi.stubGlobal('window', { showDirectoryPicker: picker });
    await expect(chooseDirectory()).resolves.toBe(root);
    expect(picker).toHaveBeenCalledWith({ id: 'cloud-tg-backup-folder', mode: 'read' });
    await expect(chooseDirectory('readwrite')).resolves.toBeUndefined();
    expect(picker).toHaveBeenLastCalledWith({ id: 'cloud-tg-restore-folder', mode: 'readwrite' });
  });

  it('keeps relative paths and reads file content only when requested', async () => {
    const getFile = vi.fn().mockResolvedValue(new File(['image'], 'image.txt'));
    const root = directory('backup', [
      ['empty', directory('empty')],
      ['images', directory('images', [['image.txt', { kind: 'file', getFile }]])],
    ]);
    const scan = await scanDirectory(root, new AbortController().signal);
    expect(scan.directories).toEqual(['empty', 'images']);
    expect(scan.files.map(({ path }) => path)).toEqual(['images/image.txt']);
    expect(getFile).not.toHaveBeenCalled();
    expect(await (await scan.files[0]?.open())?.text()).toBe('image');
  });

  it('skips macOS volume metadata directories while keeping other hidden entries', async () => {
    const entries = vi.fn().mockImplementation(() => {
      throw new DOMException('Access denied', 'NoModificationAllowedError');
    });
    const metadata = { kind: 'directory', entries };
    const root = directory('SSD', [
      ['.Spotlight-V100', metadata],
      ['.TemporaryItems', metadata],
      ['.Trashes', metadata],
      ['.fseventsd', metadata],
      ['.config', directory('.config', [['.Trashes', directory('.Trashes')]])],
      ['.env', { kind: 'file' }],
    ]);

    const scan = await scanDirectory(root, new AbortController().signal);

    expect(entries).not.toHaveBeenCalled();
    expect(scan.directories).toEqual(['.config', '.config/.Trashes']);
    expect(scan.files.map(({ path }) => path)).toEqual(['.env']);
  });

  it('skips AppleDouble files by their signature and preserves ordinary underscore names', async () => {
    const header = new Uint8Array([0, 5, 0x16, 7, 0, 2, 0, 0]);
    const metadata = new File([header, new Uint8Array(4096)], '._photo.png');
    const slice = vi.spyOn(metadata, 'slice');
    const userFile = new File(['my notes'], '._notes.txt');
    const readUserFile = vi.fn().mockResolvedValue(userFile);
    const readUnderscore = vi.fn().mockResolvedValue(new File([header], '_notes.txt'));
    const root = directory('SSD', [
      ['._notes.txt', { kind: 'file', getFile: readUserFile }],
      ['_notes.txt', { kind: 'file', getFile: readUnderscore }],
      [
        'photos',
        directory('photos', [
          ['._photo.png', { kind: 'file', getFile: vi.fn().mockResolvedValue(metadata) }],
        ]),
      ],
    ]);

    const scan = await scanDirectory(root, new AbortController().signal);

    expect(scan.files.map(({ path }) => path)).toEqual(['._notes.txt', '_notes.txt']);
    expect(scan.directories).toEqual(['photos']);
    expect(slice).toHaveBeenCalledWith(0, 4);
    expect(readUnderscore).not.toHaveBeenCalled();
    expect(await scan.files[0]?.open()).toBe(userFile);
    expect(readUserFile).toHaveBeenCalledOnce();
  });

  it('reports the path to an unreadable subdirectory', async () => {
    const unreadable = {
      kind: 'directory',
      entries(): never {
        throw new DOMException('Access denied', 'NoModificationAllowedError');
      },
    };
    const root = directory('backup', [
      ['documents', directory('documents', [['archive', unreadable]])],
    ]);

    await expect(scanDirectory(root, new AbortController().signal)).rejects.toThrow(
      '«documents/archive»',
    );
  });

  it('fails the scan on directory errors and respects cancellation', async () => {
    const root = {
      name: 'backup',
      entries: vi.fn().mockImplementation(() => {
        throw new DOMException('Unmounted', 'NotFoundError');
      }),
    } as unknown as FileSystemDirectoryHandle;
    await expect(scanDirectory(root, new AbortController().signal)).rejects.toMatchObject({
      code: 'BROWSER',
    });
    await expect(scanDirectory(root, AbortSignal.abort())).rejects.toMatchObject({
      code: 'ABORTED',
    });
  });
});
