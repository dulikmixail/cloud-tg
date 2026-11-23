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
