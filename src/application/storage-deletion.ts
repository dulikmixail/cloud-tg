import { assertNotAborted } from '@/domain/errors';
import type { BackupTransport, CheckpointStore } from '@/domain/ports';
import type { DeletionCounts, DeletionScope, DeletionWait } from '@/domain/storage-deletion';

export interface StorageDeletionPlan {
  readonly scope: DeletionScope;
  readonly counts: DeletionCounts;
  readonly checkpointCount: number;
  readonly checkpointsUnavailable: boolean;
  run(
    signal: AbortSignal,
    onDeleted: (count: number) => void,
    onWait?: DeletionWait,
  ): Promise<{
    readonly deleted: number;
    readonly messageIds: readonly number[];
    readonly clearedCheckpoints: number;
    readonly cleanupFailed: boolean;
  }>;
}

export async function prepareStorageDeletion(
  scope: DeletionScope,
  transport: BackupTransport,
  store: CheckpointStore,
  signal: AbortSignal,
  onWait?: DeletionWait,
): Promise<StorageDeletionPlan> {
  const inspection = await store.inspect(transport.accountId).catch(() => undefined);
  assertNotAborted(signal);
  const valid = inspection?.valid.filter((item) => item.accountId === transport.accountId) ?? [];
  const checkpoints = valid.filter(
    (item) => scope.kind === 'drive' || item.folder?.id === scope.id,
  );
  const checkpointIds = new Set(checkpoints.map((item) => item.id));
  if (scope.kind === 'drive') {
    for (const item of inspection?.corrupt ?? []) {
      checkpointIds.add(item.id);
    }
  }
  const remote = await transport.prepareDeletion(scope, valid, signal, onWait);
  assertNotAborted(signal);
  return {
    scope,
    counts: remote.counts,
    checkpointCount: checkpointIds.size,
    checkpointsUnavailable: inspection === undefined,
    async run(deleteSignal, onDeleted, onWait): ReturnType<StorageDeletionPlan['run']> {
      assertNotAborted(deleteSignal);
      const result = await remote.remove(deleteSignal, onDeleted, onWait);
      let clearedCheckpoints = 0;
      // Keep upload ownership available if the remote deletion stopped partway.
      for (const id of checkpointIds) {
        try {
          await store.remove(id);
          clearedCheckpoints += 1;
        } catch {
          // Attempt the remaining records even when one record cannot be removed.
        }
      }
      const clearedFolderFiles = await store
        .clearFolderFiles(transport.accountId, scope.kind === 'folder' ? scope.id : undefined)
        .then(
          () => true,
          () => false,
        );
      return {
        ...result,
        clearedCheckpoints,
        cleanupFailed:
          inspection === undefined ||
          clearedCheckpoints !== checkpointIds.size ||
          !clearedFolderFiles,
      };
    },
  };
}
