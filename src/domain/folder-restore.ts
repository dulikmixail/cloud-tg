import { assertNotAborted, BackupError } from './errors';
import type { FolderFile, FolderManifest } from './folder-manifest';
import { parentDirectoryPath } from './folder-manifest';
import type { BlobHasher } from './hashing';
import { hashBlob } from './hashing';
import type { Manifest } from './manifest';
import { sameParts } from './manifest';
import type { BackupTransport, DownloadSink, TransferProgress } from './ports';
import { restoreBackup } from './restore';

export interface FolderDestination {
  /** Returns false when a local file occupies the directory path. */
  createDirectory(path: string): Promise<boolean>;
  readFile(path: string): Promise<File | 'directory' | undefined>;
  /** Opens a new file. An occupied path is a conflict. */
  openFile(path: string, signal: AbortSignal): Promise<DownloadSink>;
}

export interface FolderRestoreProgress {
  readonly stage: 'directories' | 'files';
  readonly path: string;
  readonly completed: number;
  readonly total: number;
}

interface RestoreIssue {
  readonly path: string;
  readonly kind: 'conflict' | 'error';
  readonly message: string;
}

export interface FolderRestoreSummary {
  readonly restored: number;
  readonly unchanged: number;
  readonly issues: readonly RestoreIssue[];
}

type FolderRestoreResult = FolderRestoreSummary &
  ({ readonly status: 'finished' } | { readonly status: 'stopped'; readonly error: unknown });

interface FolderRestoreOptions {
  readonly signal: AbortSignal;
  readonly hash?: BlobHasher;
  readonly onProgress: (progress: FolderRestoreProgress) => void;
  readonly onTransferProgress: (progress: TransferProgress) => void;
}

export async function loadFolderFileManifest(
  file: FolderFile,
  transport: BackupTransport,
  signal: AbortSignal,
): Promise<Manifest> {
  const description = await transport.loadManifest(file.backup, signal);
  if (!sameParts(description.parts, file.parts)) {
    throw new BackupError('INVALID_DATA', 'Части файла не совпадают с манифестом папки.');
  }
  return description;
}

async function restoreFileAtPath(
  file: FolderFile,
  transport: BackupTransport,
  destination: FolderDestination,
  { signal, hash = hashBlob, onTransferProgress }: FolderRestoreOptions,
): Promise<'restored' | 'unchanged'> {
  const { path, backup } = file;
  const existing = await destination.readFile(path);
  assertNotAborted(signal);
  if (existing === 'directory') {
    throw new BackupError('CONFLICT', 'На месте файла уже есть папка.');
  }
  if (existing) {
    if (existing.size !== backup.size || (await hash(existing, signal)) !== file.sha256) {
      throw new BackupError('CONFLICT', 'На диске есть файл с другим содержимым.');
    }
    return 'unchanged';
  }

  const manifest = await loadFolderFileManifest(file, transport, signal);
  assertNotAborted(signal);
  const sink = await destination.openFile(path, signal);
  await restoreBackup(manifest, transport, sink, {
    signal,
    expectedSha256: file.sha256,
    onProgress(progress) {
      onTransferProgress({ ...progress, name: path });
    },
  });
  return 'restored';
}

export async function restoreFolder(
  manifest: FolderManifest,
  transport: BackupTransport,
  destination: FolderDestination,
  options: FolderRestoreOptions,
): Promise<FolderRestoreResult> {
  if (manifest.status !== 'complete') {
    throw new BackupError('INVALID_DATA', 'Этот бэкап папки ещё не завершён.');
  }

  const { signal, onProgress } = options;
  const counts = { restored: 0, unchanged: 0 };
  const issues: RestoreIssue[] = [];
  const blocked = new Set<string>();
  try {
    // A parent path sorts before its descendants, including for older manifests.
    for (const [index, path] of manifest.directories.toSorted().entries()) {
      assertNotAborted(signal);
      onProgress({
        stage: 'directories',
        path,
        completed: index,
        total: manifest.directories.length,
      });
      if (blocked.has(parentDirectoryPath(path))) {
        blocked.add(path);
      } else if (!(await destination.createDirectory(path))) {
        blocked.add(path);
        issues.push({ path, kind: 'conflict', message: 'На месте подпапки уже есть файл.' });
      }
    }

    for (const [index, file] of manifest.files.entries()) {
      assertNotAborted(signal);
      const { path } = file;
      onProgress({ stage: 'files', path, completed: index, total: manifest.files.length });
      if (blocked.has(parentDirectoryPath(path))) {
        issues.push({
          path,
          kind: 'conflict',
          message: 'Родительская папка недоступна из-за конфликта.',
        });
        continue;
      }

      try {
        const outcome = await restoreFileAtPath(file, transport, destination, options);
        counts[outcome] += 1;
      } catch (error) {
        assertNotAborted(signal);
        if (!(error instanceof BackupError)) {
          throw error;
        }
        if (error.code === 'CONFLICT') {
          issues.push({ path, kind: 'conflict', message: error.message });
        } else if (['MISSING_PART', 'CHECKSUM', 'INVALID_DATA'].includes(error.code)) {
          issues.push({ path, kind: 'error', message: error.message });
        } else {
          throw error;
        }
      }
    }
    assertNotAborted(signal);
    return { ...counts, issues, status: 'finished' };
  } catch (error) {
    return { ...counts, issues, status: 'stopped', error };
  }
}
