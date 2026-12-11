import { assertNotAborted, BackupError } from '@/domain/errors';
import type { FolderCatalogEntry, FolderFile, FolderManifest } from '@/domain/folder-manifest';
import {
  folderMetadata,
  isNewerFolderEntry,
  parseFolderManifest,
  serializeFolderManifest,
} from '@/domain/folder-manifest';
import type { CatalogEntry, Manifest, Part } from '@/domain/manifest';
import { matchesMetadata, metadataFromManifest, parseManifest } from '@/domain/manifest';
import type {
  BackupReference,
  BackupTransport,
  ByteRange,
  Checkpoint,
  CheckpointInspection,
  CheckpointStore,
  FindPartRequest,
  FolderFileCheckpoint,
  FolderProgressScope,
  UploadPartRequest,
} from '@/domain/ports';
import type { BackupDocument, DeletionScope, PreparedDeletion } from '@/domain/storage-deletion';
import { countDeletionDocuments, selectDocumentsForDeletion } from '@/domain/storage-deletion';
import { uploadBackup } from '@/domain/upload';

export class MemoryCheckpoints implements CheckpointStore {
  private readonly records = new Map<string, Checkpoint>();
  private readonly folderFiles = new Map<string, FolderFileCheckpoint>();

  public list(accountId: string): Promise<readonly Checkpoint[]> {
    return Promise.resolve(
      [...this.records.values()].filter((item) => item.accountId === accountId),
    );
  }

  public async inspect(accountId: string): Promise<CheckpointInspection> {
    return { valid: await this.list(accountId), corrupt: [] };
  }

  public put(checkpoint: Checkpoint): Promise<void> {
    this.records.set(checkpoint.id, checkpoint);
    return Promise.resolve();
  }

  public remove(id: string): Promise<void> {
    this.records.delete(id);
    return Promise.resolve();
  }

  public listFolderFiles(scope: FolderProgressScope): Promise<readonly FolderFile[]> {
    return Promise.resolve(
      [...this.folderFiles.values()]
        .filter(
          (item) =>
            item.accountId === scope.accountId &&
            item.folderId === scope.folderId &&
            item.baseMessageId === scope.baseMessageId,
        )
        .map(({ file }) => file),
    );
  }

  public putFolderFile(checkpoint: FolderFileCheckpoint): Promise<void> {
    const { accountId, folderId, file } = checkpoint;
    this.folderFiles.set(JSON.stringify([accountId, folderId, file.path]), checkpoint);
    return Promise.resolve();
  }

  public clearFolderFiles(accountId: string, folderId?: string): Promise<void> {
    for (const [key, record] of this.folderFiles) {
      if (
        record.accountId === accountId &&
        (folderId === undefined || record.folderId === folderId)
      ) {
        this.folderFiles.delete(key);
      }
    }
    return Promise.resolve();
  }
}

interface DemoPart {
  readonly uploadId: string;
  readonly folderId?: string;
  readonly part: Part;
  readonly blob: Blob;
}

function matchesPart(stored: DemoPart, request: FindPartRequest): boolean {
  return (
    stored.uploadId === request.uploadId &&
    (stored.folderId === undefined || stored.folderId === request.folderId) &&
    stored.part.index === request.index &&
    stored.part.sha256 === request.sha256 &&
    stored.blob.size === request.size
  );
}

export class DemoTransport implements BackupTransport {
  public readonly accountId = 'demo';
  private nextMessageId = 1;
  private readonly parts = new Map<number, DemoPart>();
  private readonly backups = new Map<
    string,
    { readonly entry: CatalogEntry; readonly json: string }
  >();
  private readonly folders = new Map<
    number,
    { readonly entry: FolderCatalogEntry; readonly json: string }
  >();

  public listBackups(signal: AbortSignal, folderId?: string): Promise<readonly CatalogEntry[]> {
    assertNotAborted(signal);
    return Promise.resolve(
      [...this.backups.values()]
        .map((item) => item.entry)
        .filter((entry) => !folderId || entry.folder?.id === folderId)
        .reverse(),
    );
  }

  public listFolders(signal: AbortSignal): Promise<readonly FolderCatalogEntry[]> {
    assertNotAborted(signal);
    const latest = new Map<string, FolderCatalogEntry>();
    for (const { entry } of this.folders.values()) {
      const current = latest.get(entry.id);
      if (!current || isNewerFolderEntry(entry, current)) {
        latest.set(entry.id, entry);
      }
    }
    return Promise.resolve([...latest.values()].toSorted((a, b) => b.messageId - a.messageId));
  }

  public commitFolder(manifest: FolderManifest, signal: AbortSignal): Promise<FolderCatalogEntry> {
    assertNotAborted(signal);
    const json = serializeFolderManifest(manifest);
    const entry = { ...folderMetadata(manifest), messageId: this.nextMessageId++ };
    this.folders.set(entry.messageId, { entry, json });
    return Promise.resolve(entry);
  }

  public loadFolderManifest(
    entry: FolderCatalogEntry,
    signal: AbortSignal,
  ): Promise<FolderManifest> {
    assertNotAborted(signal);
    const folder = this.folders.get(entry.messageId);
    if (!folder) {
      throw new BackupError('MISSING_PART', 'Описание папки не найдено.');
    }
    return Promise.resolve(parseFolderManifest(folder.json, entry));
  }

  public async availableBackups(
    references: readonly BackupReference[],
    signal: AbortSignal,
  ): Promise<ReadonlySet<number>> {
    const available = new Set<number>();
    for (const { backup, parts } of references) {
      assertNotAborted(signal);
      const entry = this.backups.get(backup.id)?.entry;
      if (entry?.messageId !== backup.messageId || !matchesMetadata(entry, backup)) {
        continue;
      }
      const present = await Promise.all(
        parts.map((part) =>
          this.hasPart(part.messageId, {
            ...part,
            uploadId: backup.id,
            ...(backup.folder ? { folderId: backup.folder.id } : {}),
            signal,
          }),
        ),
      );
      if (present.every(Boolean)) {
        available.add(backup.messageId);
      }
    }
    assertNotAborted(signal);
    return available;
  }

  public findBackup(uploadId: string, signal: AbortSignal): Promise<CatalogEntry | undefined> {
    assertNotAborted(signal);
    return Promise.resolve(this.backups.get(uploadId)?.entry);
  }

  public uploadPart(request: UploadPartRequest): Promise<Part> {
    assertNotAborted(request.signal);
    const part: Part = {
      index: request.index,
      size: request.data.size,
      sha256: request.sha256,
      messageId: this.nextMessageId++,
    };
    this.parts.set(part.messageId, {
      part,
      uploadId: request.uploadId,
      ...(request.folderId ? { folderId: request.folderId } : {}),
      blob: request.data,
    });
    request.onProgress(request.data.size);
    return Promise.resolve(part);
  }

  public findPart(request: FindPartRequest): Promise<Part | undefined> {
    assertNotAborted(request.signal);
    return Promise.resolve(
      [...this.parts.values()].find((part) => matchesPart(part, request))?.part,
    );
  }

  public hasPart(messageId: number, request: FindPartRequest): Promise<boolean> {
    assertNotAborted(request.signal);
    const stored = this.parts.get(messageId);
    return Promise.resolve(stored !== undefined && matchesPart(stored, request));
  }

  public commitBackup(manifest: Manifest, signal: AbortSignal): Promise<CatalogEntry> {
    assertNotAborted(signal);
    const existing = this.backups.get(manifest.id);
    if (existing) {
      return Promise.resolve(existing.entry);
    }
    const entry = { ...metadataFromManifest(manifest), messageId: this.nextMessageId++ };
    this.backups.set(manifest.id, { entry, json: JSON.stringify(manifest) });
    return Promise.resolve(entry);
  }

  public loadManifest(entry: CatalogEntry, signal: AbortSignal): Promise<Manifest> {
    assertNotAborted(signal);
    const backup = this.backups.get(entry.id);
    if (backup?.entry.messageId !== entry.messageId || !matchesMetadata(backup.entry, entry)) {
      throw new BackupError('INVALID_DATA', 'Не найдено описание копии.');
    }
    return Promise.resolve(parseManifest(backup.json));
  }

  public deleteBackup(entry: CatalogEntry, signal: AbortSignal): Promise<void> {
    assertNotAborted(signal);
    const backup = this.backups.get(entry.id);
    if (backup?.entry.messageId !== entry.messageId) {
      throw new BackupError('INVALID_DATA', 'Копия не найдена. Обновите список файлов.');
    }
    if (backup.entry.folder) {
      throw new BackupError(
        'CONFLICT',
        'Файл входит в бэкап папки. Его отдельное удаление недоступно.',
      );
    }
    for (const part of parseManifest(backup.json).parts) {
      this.parts.delete(part.messageId);
    }
    this.backups.delete(entry.id);
    return Promise.resolve();
  }

  public async prepareDeletion(
    scope: DeletionScope,
    checkpoints: readonly Checkpoint[],
    signal: AbortSignal,
  ): Promise<PreparedDeletion> {
    assertNotAborted(signal);
    const documents: BackupDocument[] = [
      ...[...this.parts.values()].map(({ part, uploadId, folderId }) => ({
        ...part,
        uploadId,
        folderId,
        kind: 'part' as const,
      })),
      ...[...this.backups.values()].map(({ entry }) => ({ ...entry, kind: 'file' as const })),
      ...[...this.folders.values()].map(({ entry }) => ({ ...entry, kind: 'folder' as const })),
    ];
    async function* snapshots(transport: DemoTransport): AsyncIterable<FolderManifest> {
      for (const { entry } of transport.folders.values()) {
        if (scope.kind === 'folder' && entry.id === scope.id && entry.fileCount !== null) {
          yield await transport.loadFolderManifest(entry, signal);
        }
      }
    }
    const selected = await selectDocumentsForDeletion(
      scope,
      documents,
      snapshots(this),
      checkpoints,
    );
    assertNotAborted(signal);
    return {
      counts: countDeletionDocuments(selected),
      remove: (deleteSignal, onDeleted): ReturnType<PreparedDeletion['remove']> => {
        assertNotAborted(deleteSignal);
        let deleted = 0;
        const messageIds: number[] = [];
        for (const document of selected) {
          assertNotAborted(deleteSignal);
          messageIds.push(document.messageId);
          const removed =
            document.kind === 'part'
              ? this.parts.delete(document.messageId)
              : document.kind === 'folder'
                ? this.folders.delete(document.messageId)
                : this.backups.get(document.id)?.entry.messageId === document.messageId &&
                  this.backups.delete(document.id);
          if (removed) {
            deleted += 1;
          }
        }
        onDeleted(deleted);
        return Promise.resolve({ deleted, messageIds });
      },
    };
  }

  public async *downloadPart(
    part: Part,
    signal: AbortSignal,
    range?: ByteRange,
  ): AsyncIterable<Uint8Array> {
    const data = this.parts.get(part.messageId);
    if (!data) {
      throw new BackupError('MISSING_PART', 'Часть файла не найдена.');
    }
    const blob = range ? data.blob.slice(range.start, range.end) : data.blob;
    const reader = blob.stream().getReader();
    try {
      for (;;) {
        assertNotAborted(signal);
        const result = await reader.read();
        if (result.done) {
          break;
        }
        yield result.value;
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  }
}

export async function createDemo(): Promise<{
  readonly transport: BackupTransport;
  readonly checkpoints: CheckpointStore;
}> {
  const transport = new DemoTransport();
  const checkpoints = new MemoryCheckpoints();
  const files = [
    new File(
      [
        '# Добро пожаловать в Cloud TG\n\nЗагрузите свой файл и восстановите его.\n\nВ деморежиме данные остаются в памяти этой вкладки. Для реальных резервных копий подключите Telegram.\n',
      ],
      'Начните здесь.md',
      { type: 'text/markdown' },
    ),
    new File(
      [
        JSON.stringify(
          { project: 'Cloud TG', storage: 'Saved Messages', checksum: 'SHA-256', version: 1 },
          null,
          2,
        ),
      ],
      'Настройки проекта.json',
      { type: 'application/json' },
    ),
    new File(
      [
        'Идеи на выходные\n\n1. Разобрать фотографии\n2. Сохранить важные документы\n3. Проверить восстановление копии\n',
      ],
      'Личные заметки.txt',
      { type: 'text/plain' },
    ),
  ];
  for (const file of files) {
    await uploadBackup(file, transport, checkpoints, {
      signal: new AbortController().signal,
      onProgress() {
        /* No UI during seeding. */
      },
    });
  }
  return { transport, checkpoints };
}
