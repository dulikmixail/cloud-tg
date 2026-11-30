import { BackupError } from './errors';
import type { FolderCatalogEntry, FolderManifest } from './folder-manifest';
import type { CatalogEntry, Part } from './manifest';
import type { Checkpoint } from './ports';

export type DeletionScope =
  | { readonly kind: 'drive' }
  | { readonly kind: 'folder'; readonly id: string; readonly name: string };

type StoredPart = Part & {
  readonly kind: 'part';
  readonly uploadId: string;
  readonly folderId?: string | undefined;
};
export type BackupDocument =
  | StoredPart
  | (CatalogEntry & { readonly kind: 'file' })
  | (FolderCatalogEntry & { readonly kind: 'folder' });

export interface DeletionCounts {
  readonly parts: number;
  readonly files: number;
  readonly folders: number;
}

export type DeletionWait = (remainingSeconds: number | undefined) => void;

export interface PreparedDeletion {
  readonly counts: DeletionCounts;
  remove(
    signal: AbortSignal,
    onDeleted: (count: number) => void,
    onWait?: DeletionWait,
  ): Promise<{ readonly deleted: number; readonly messageIds: readonly number[] }>;
}

export function countDeletionDocuments(documents: readonly BackupDocument[]): DeletionCounts {
  const counts = { parts: 0, files: 0, folders: 0 };
  for (const document of documents) {
    if (document.kind === 'part') {
      counts.parts += 1;
    } else if (document.kind === 'file') {
      counts.files += 1;
    } else {
      counts.folders += 1;
    }
  }
  return counts;
}

export async function selectDocumentsForDeletion(
  scope: DeletionScope,
  documents: readonly BackupDocument[],
  snapshots: AsyncIterable<FolderManifest>,
  checkpoints: readonly Checkpoint[],
): Promise<readonly BackupDocument[]> {
  let selected = documents;
  if (scope.kind === 'folder') {
    const owned = new Set<string>();
    const foreign = new Set<string>();
    const recordOwner = (uploadId: string, folderId: string | undefined): void => {
      (folderId === scope.id ? owned : foreign).add(uploadId);
    };
    const parts = new Map<number, StoredPart>();
    for (const document of documents) {
      if (document.kind === 'file') {
        recordOwner(document.id, document.folder?.id);
      } else if (document.kind === 'part') {
        parts.set(document.messageId, document);
        if (document.folderId !== undefined) {
          recordOwner(document.uploadId, document.folderId);
        }
      }
    }
    for (const checkpoint of checkpoints) {
      recordOwner(checkpoint.id, checkpoint.folder?.id);
    }
    const unattributed = [...parts.values()].some(
      (part) => !owned.has(part.uploadId) && !foreign.has(part.uploadId),
    );
    if (unattributed) {
      // Older parts can lose their folder ID when their file manifest is deleted.
      for await (const snapshot of snapshots) {
        if (snapshot.id !== scope.id) {
          continue;
        }
        for (const file of snapshot.files) {
          if (owned.has(file.backup.id) || foreign.has(file.backup.id)) {
            continue;
          }
          if (
            file.parts.some((part) => {
              const stored = parts.get(part.messageId);
              return (
                stored?.uploadId === file.backup.id &&
                stored.index === part.index &&
                stored.size === part.size &&
                stored.sha256 === part.sha256
              );
            })
          ) {
            owned.add(file.backup.id);
          }
        }
      }
    }
    if ([...owned].some((id) => foreign.has(id))) {
      throw new BackupError(
        'CONFLICT',
        'У частей найдены разные владельцы. Удаление папки остановлено.',
      );
    }
    selected = documents.filter((document) => {
      if (document.kind === 'part') {
        return owned.has(document.uploadId);
      }
      return document.kind === 'folder'
        ? document.id === scope.id
        : document.folder?.id === scope.id;
    });
  }
  // Keep descriptions until their parts are gone, including after a partial failure.
  return [
    ...selected.filter((document) => document.kind === 'part'),
    ...selected.filter((document) => document.kind === 'file'),
    ...selected.filter((document) => document.kind === 'folder'),
  ];
}
