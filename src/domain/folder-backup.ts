import { DEFAULT_CHUNK_SIZE } from './constants';
import { assertNotAborted, BackupError } from './errors';
import type { FolderCatalogEntry, FolderFile, FolderManifest } from './folder-manifest';
import { folderFileKey, isNewerFolderEntry } from './folder-manifest';
import type { BlobHasher } from './hashing';
import { hashBlob } from './hashing';
import type { CatalogEntry } from './manifest';
import type { BackupReference, BackupTransport, CheckpointStore, TransferProgress } from './ports';
import { uploadBackupWithManifest } from './upload';

export interface FolderSource {
  readonly directories: readonly string[];
  readonly files: ReadonlyArray<{ readonly path: string; open(): Promise<File> }>;
}

export interface FolderTarget {
  readonly id: string;
  readonly name: string;
  readonly latest?: FolderCatalogEntry;
}

export interface FolderBackupProgress {
  readonly stage: 'scanning' | 'hashing' | 'saving' | 'committing';
  readonly path?: string;
  readonly total?: number;
  readonly uploaded: number;
  readonly reused: number;
  readonly fileProgress?: { readonly completedBytes: number; readonly totalBytes: number };
}

interface FolderBackupOptions {
  readonly signal: AbortSignal;
  readonly chunkSize?: number;
  readonly maxFileSize?: number;
  readonly hash?: BlobHasher;
  readonly knownBackups: readonly CatalogEntry[];
  readonly onFolder: (entry: FolderCatalogEntry) => void;
  readonly onFile: (entry: CatalogEntry) => void;
  readonly onProgress: (progress: FolderBackupProgress) => void;
  readonly onTransferProgress: (progress: TransferProgress) => void;
}

async function findReusableFile(
  candidates: readonly CatalogEntry[],
  file: File,
  transport: BackupTransport,
  signal: AbortSignal,
): Promise<BackupReference | undefined> {
  for (const backup of candidates) {
    if (backup.size !== file.size || backup.name !== file.name) {
      continue;
    }
    try {
      const manifest = await transport.loadManifest(backup, signal);
      const reference = { backup, parts: manifest.parts };
      if ((await transport.availableBackups([reference], signal)).has(backup.messageId)) {
        return reference;
      }
    } catch (error) {
      if (
        !(error instanceof BackupError) ||
        !['MISSING_PART', 'INVALID_DATA'].includes(error.code)
      ) {
        throw error;
      }
    }
  }
  return undefined;
}

export async function backupFolder(
  source: FolderSource,
  target: FolderTarget,
  transport: BackupTransport,
  checkpoints: CheckpointStore,
  options: FolderBackupOptions,
): Promise<{ readonly uploaded: number; readonly reused: number; readonly saved: boolean }> {
  const { signal, onFolder, onFile, onProgress, onTransferProgress } = options;
  const { id, name } = target;
  assertNotAborted(signal);
  const remote = (await transport.listFolders(signal)).find((entry) => entry.id === id);
  const latest =
    remote && (!target.latest || isNewerFolderEntry(remote, target.latest))
      ? remote
      : target.latest;
  const previous = latest ? await transport.loadFolderManifest(latest, signal) : undefined;
  const draft = {
    format: 'cloud-tg-folder',
    version: 1,
    id,
    name,
    createdAt: new Date().toISOString(),
    status: 'draft',
    directories: [],
    files: [],
  } as const;
  if (latest) {
    onFolder(latest);
  } else {
    // Register the folder before sending data so even an interrupted first run can be selected again.
    onFolder(await transport.commitFolder(draft, signal));
  }

  const currentPaths = new Set(source.files.map(({ path }) => path));
  const previousFiles = new Map(
    previous?.files.filter(({ path }) => currentPaths.has(path)).map((file) => [file.path, file]),
  );
  const available = await transport.availableBackups([...previousFiles.values()], signal);
  const candidates = new Map<string, CatalogEntry[]>();
  if (latest) {
    const entries = await transport.listBackups(signal, id);
    const unique = new Map(
      [...entries, ...options.knownBackups].map((entry) => [entry.messageId, entry]),
    );
    for (const entry of [...unique.values()].toSorted((a, b) => b.messageId - a.messageId)) {
      if (entry.folder?.id !== id || available.has(entry.messageId)) {
        continue;
      }
      const matches = candidates.get(entry.folder.key);
      if (matches) {
        matches.push(entry);
      } else {
        candidates.set(entry.folder.key, [entry]);
      }
    }
  }
  const pending = new Set(
    (await checkpoints.list(transport.accountId))
      .filter((item) => item.folder?.id === id)
      .map((item) => item.id),
  );
  const directories = source.directories.toSorted();
  const files: FolderFile[] = [];
  let uploaded = 0;
  let reused = 0;
  const total = source.files.length;
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const hash = options.hash ?? hashBlob;
  const sortedFiles = source.files.toSorted((a, b) =>
    a.path < b.path ? -1 : Number(a.path > b.path),
  );

  for (const input of sortedFiles) {
    assertNotAborted(signal);
    const { path } = input;
    const saving = { stage: 'saving', path, total, uploaded, reused } as const;
    onProgress(saving);
    const file = await input.open();
    if (options.maxFileSize !== undefined && file.size > options.maxFileSize) {
      throw new BackupError('LIMIT', `Файл «${path}» превышает лимит деморежима 32 МиБ.`);
    }
    const hashFileData: BlobHasher = async (blob, abortSignal, onHashed) => {
      try {
        return await hash(blob, abortSignal, onHashed);
      } catch (error) {
        assertNotAborted(abortSignal);
        if (error instanceof BackupError) {
          throw error;
        }
        throw new BackupError(
          'BROWSER',
          `Не удалось прочитать «${path}». Проверьте диск и запустите копирование снова.`,
        );
      }
    };
    function reportHashProgress(completedBytes: number): void {
      onProgress({
        ...saving,
        stage: 'hashing',
        fileProgress: { completedBytes, totalBytes: file.size },
      });
    }
    reportHashProgress(0);
    const sha256 = await hashFileData(file, signal, reportHashProgress);
    assertNotAborted(signal);
    onProgress(saving);
    const old = previousFiles.get(path);
    const key = folderFileKey(id, path, sha256);
    let reference =
      old?.sha256 === sha256 && old.backup.size === file.size && available.has(old.backup.messageId)
        ? old
        : await findReusableFile(candidates.get(key) ?? [], file, transport, signal);
    if (reference) {
      if (pending.has(reference.backup.id)) {
        await checkpoints.remove(reference.backup.id);
      }
      reused += 1;
    } else {
      const { entry, manifest } = await uploadBackupWithManifest(file, transport, checkpoints, {
        signal,
        chunkSize,
        folder: { id, key },
        hash: hashFileData,
        onProgress: (progress) => {
          onTransferProgress({ ...progress, name: path });
        },
      });
      reference = { backup: entry, parts: manifest.parts };
      onFile(entry);
      uploaded += 1;
    }
    files.push({
      path,
      sha256,
      lastModified: file.lastModified,
      backup: reference.backup,
      parts: reference.parts,
    });
  }

  assertNotAborted(signal);
  const manifest: FolderManifest = {
    ...draft,
    createdAt: new Date().toISOString(),
    status: 'complete',
    directories,
    files,
  };
  if (
    previous?.status === 'complete' &&
    JSON.stringify(previous.directories) === JSON.stringify(directories) &&
    JSON.stringify(previous.files) === JSON.stringify(files)
  ) {
    return { uploaded, reused, saved: false };
  }
  onProgress({ stage: 'committing', total, uploaded, reused });
  onFolder(await transport.commitFolder(manifest, signal));
  return { uploaded, reused, saved: true };
}
