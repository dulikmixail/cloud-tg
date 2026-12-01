import type { AppSession } from '@/application/session';
import type { StorageDeletionPlan } from '@/application/storage-deletion';
import type { FolderBackupProgress, FolderTarget } from '@/domain/folder-backup';
import type { FolderCatalogEntry } from '@/domain/folder-manifest';
import type { FolderRestoreProgress, FolderRestoreSummary } from '@/domain/folder-restore';
import type { CatalogEntry } from '@/domain/manifest';
import type { Checkpoint, CheckpointInspection, TransferProgress } from '@/domain/ports';

export const NEW_FOLDER = 'new';

export interface FolderSelection {
  readonly directory: FileSystemDirectoryHandle;
  readonly targets: readonly FolderTarget[];
  readonly targetId: string;
}

export interface FolderCatalog {
  readonly entries: readonly FolderCatalogEntry[];
  readonly loading: boolean;
  readonly error: string | undefined;
}

export interface FolderRestoreReport {
  readonly name: string;
  readonly destination: string;
  readonly status: 'finished' | 'stopped';
  readonly summary: FolderRestoreSummary;
}

export interface DriveState {
  readonly entries: readonly CatalogEntry[];
  readonly pending: readonly Checkpoint[];
  readonly corrupt: CheckpointInspection['corrupt'];
  readonly storageAvailable: boolean;
  readonly checkpointWarning: string | undefined;
  readonly loading: boolean;
  readonly transferring: boolean;
  readonly progress: TransferProgress | undefined;
  readonly folderProgress: FolderBackupProgress | undefined;
  readonly folderSelection: FolderSelection | undefined;
  readonly folderCatalog: FolderCatalog;
  readonly folderRestoreProgress: FolderRestoreProgress | 'loading' | undefined;
  readonly folderRestoreReport: FolderRestoreReport | undefined;
  readonly deletionPlan: StorageDeletionPlan | undefined;
  readonly deletionProgress: string | undefined;
  readonly bytesPerSecond: number | undefined;
  readonly error: string | undefined;
  readonly notice: string | undefined;
}

export const initialDriveState: DriveState = {
  entries: [],
  pending: [],
  corrupt: [],
  storageAvailable: true,
  checkpointWarning: undefined,
  loading: true,
  transferring: false,
  progress: undefined,
  folderProgress: undefined,
  folderSelection: undefined,
  folderCatalog: { entries: [], loading: true, error: undefined },
  folderRestoreProgress: undefined,
  folderRestoreReport: undefined,
  deletionPlan: undefined,
  deletionProgress: undefined,
  bytesPerSecond: undefined,
  error: undefined,
  notice: undefined,
};

type CheckpointState = Pick<
  DriveState,
  'pending' | 'corrupt' | 'checkpointWarning' | 'storageAvailable'
>;

export async function readCheckpointState(session: AppSession): Promise<CheckpointState> {
  try {
    const { valid, corrupt } = await session.checkpoints.inspect(session.transport.accountId);
    return {
      pending: valid,
      corrupt,
      storageAvailable: true,
      checkpointWarning:
        corrupt.length > 0
          ? `Найдено повреждённых записей прогресса: ${String(corrupt.length)}. Удалите их в разделе «Передачи».`
          : undefined,
    };
  } catch {
    return {
      pending: [],
      corrupt: [],
      storageAvailable: false,
      checkpointWarning:
        'Локальный прогресс недоступен. Новые загрузки остановлены; готовые копии можно восстановить.',
    };
  }
}

export function selectSavedFolder(current: DriveState, folder: FolderTarget): DriveState {
  if (!current.folderSelection) {
    return current;
  }
  return {
    ...current,
    folderCatalog: folder.latest
      ? {
          ...current.folderCatalog,
          entries: [
            folder.latest,
            ...current.folderCatalog.entries.filter((entry) => entry.id !== folder.id),
          ],
        }
      : current.folderCatalog,
    folderSelection: {
      ...current.folderSelection,
      targets: [folder, ...current.folderSelection.targets.filter((item) => item.id !== folder.id)],
      targetId: folder.id,
    },
  };
}
