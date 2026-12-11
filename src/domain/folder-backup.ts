import { DEFAULT_CHUNK_SIZE } from './constants';
import { assertNotAborted, BackupError } from './errors';
import type { FolderCatalogEntry, FolderFile, FolderManifest } from './folder-manifest';
import { folderFileKey, isNewerFolderEntry, sameFolderContents } from './folder-manifest';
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
  readonly fastResume?: boolean;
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
  const { accountId } = transport;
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
  // Register the folder before sending data so even an interrupted first run can be selected again.
  const base = latest ?? (await transport.commitFolder(draft, signal));
  onFolder(base);
  const progressScope = { accountId, folderId: id, baseMessageId: base.messageId };
  if (latest && !options.fastResume) {
    await checkpoints.clearFolderFiles(accountId, id);
  }
  const savedProgress = options.fastResume
    ? await checkpoints.listFolderFiles(progressScope).catch(() => [])
    : [];

  const currentPaths = new Set(source.files.map(({ path }) => path));
  const previousFiles = new Map(
    previous?.files.filter(({ path }) => currentPaths.has(path)).map((file) => [file.path, file]),
  );
  const savedFiles = new Map(
    savedProgress.filter(({ path }) => currentPaths.has(path)).map((file) => [file.path, file]),
  );
  const references = new Map(
    [...previousFiles.values(), ...savedFiles.values()].map((file) => [
      file.backup.messageId,
      file,
    ]),
  );
  const available = await transport.availableBackups([...references.values()], signal);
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
  const pendingFiles = (await checkpoints.list(accountId)).filter((item) => item.folder?.id === id);
  const pending = new Set(pendingFiles.map(({ id }) => id));
  const pendingNames = new Set(pendingFiles.map(({ name }) => name));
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
    assertNotAborted(signal);
    if (options.maxFileSize !== undefined && file.size > options.maxFileSize) {
      throw new BackupError('LIMIT', `Файл «${path}» превышает лимит деморежима 32 МиБ.`);
    }
    const saved = savedFiles.get(path);
    // Older per-file checkpoints have only the basename. Keep full verification for any match.
    if (
      saved?.backup.size === file.size &&
      saved.backup.name === file.name &&
      saved.lastModified === file.lastModified &&
      available.has(saved.backup.messageId) &&
      !pendingNames.has(file.name)
    ) {
      files.push(saved);
      reused += 1;
      continue;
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
    const key = folderFileKey(id, path, sha256);
    const confirmed = [saved, previousFiles.get(path)].find(
      (entry) =>
        entry?.sha256 === sha256 &&
        entry.backup.size === file.size &&
        available.has(entry.backup.messageId),
    );
    let reference =
      confirmed ?? (await findReusableFile(candidates.get(key) ?? [], file, transport, signal));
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
    const processed = {
      path,
      sha256,
      lastModified: file.lastModified,
      backup: reference.backup,
      parts: reference.parts,
    };
    // This cache speeds up a future resume. The published file still supports a full recheck.
    await checkpoints.putFolderFile({ ...progressScope, file: processed }).catch(() => undefined);
    files.push(processed);
  }

  assertNotAborted(signal);
  const manifest: FolderManifest = {
    ...draft,
    createdAt: new Date().toISOString(),
    status: 'complete',
    directories,
    files,
  };
  const saved = previous?.status !== 'complete' || !sameFolderContents(previous, manifest);
  if (saved) {
    onProgress({ stage: 'committing', total, uploaded, reused });
    onFolder(await transport.commitFolder(manifest, signal));
  }
  await checkpoints.clearFolderFiles(accountId, id).catch(() => undefined);
  return { uploaded, reused, saved };
}
