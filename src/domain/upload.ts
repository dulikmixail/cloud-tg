import { planChunks } from './chunks';
import { DEFAULT_CHUNK_SIZE } from './constants';
import { assertNotAborted, BackupError } from './errors';
import type { BlobHasher } from './hashing';
import { fingerprintFile, hashBlob } from './hashing';
import type { CatalogEntry, FolderFileOrigin, Manifest } from './manifest';
import { fileNameSchema, manifestSchema } from './manifest';
import type { BackupTransport, Checkpoint, CheckpointStore, TransferProgress } from './ports';
import { checkpointSchema } from './ports';

export interface UploadOptions {
  readonly signal: AbortSignal;
  readonly onProgress: (progress: TransferProgress) => void;
  readonly chunkSize?: number;
  readonly folder?: FolderFileOrigin;
  readonly hash?: BlobHasher;
}

export async function uploadBackup(
  file: File,
  transport: BackupTransport,
  store: CheckpointStore,
  options: UploadOptions,
): Promise<CatalogEntry> {
  return (await uploadBackupWithManifest(file, transport, store, options)).entry;
}

async function verifyCommittedBackup(
  entry: CatalogEntry,
  file: File,
  checkpoint: Checkpoint,
  transport: BackupTransport,
  { signal, onProgress, folder, hash = hashBlob }: UploadOptions,
): Promise<Manifest> {
  if (entry.size !== file.size) {
    throw new BackupError('INVALID_DATA', 'Размер сохранённой копии не совпадает с исходным.');
  }
  const manifest = manifestSchema.parse(await transport.loadManifest(entry, signal));
  if (
    manifest.id !== checkpoint.id ||
    manifest.id !== entry.id ||
    manifest.name !== file.name ||
    manifest.size !== file.size ||
    manifest.folder?.id !== folder?.id ||
    manifest.folder?.key !== folder?.key
  ) {
    throw new BackupError(
      'INVALID_DATA',
      'Описание сохранённой копии не совпадает с исходным файлом.',
    );
  }
  for (const part of manifest.parts) {
    assertNotAborted(signal);
    const start = part.index * manifest.chunkSize;
    onProgress({
      stage: 'hashing',
      name: file.name,
      completedBytes: start,
      totalBytes: file.size,
      part: part.index + 1,
      partCount: manifest.parts.length,
    });
    const digest = await hash(file.slice(start, start + part.size), signal);
    if (digest !== part.sha256) {
      throw new BackupError(
        'CHECKSUM',
        'Исходный файл изменился. Начните отдельную резервную копию.',
      );
    }
  }
  assertNotAborted(signal);
  const available = await transport.availableBackups(
    [{ backup: entry, parts: manifest.parts }],
    signal,
  );
  assertNotAborted(signal);
  if (!available.has(entry.messageId)) {
    throw new BackupError(
      'MISSING_PART',
      'Часть копии или её описание отсутствует либо изменено в Telegram. Чтобы создать новую копию, забудьте прогресс в разделе «Передачи» и запустите бэкап снова.',
    );
  }
  return manifest;
}

export async function uploadBackupWithManifest(
  file: File,
  transport: BackupTransport,
  store: CheckpointStore,
  options: UploadOptions,
): Promise<{ readonly entry: CatalogEntry; readonly manifest: Manifest }> {
  const { signal, onProgress, folder, hash = hashBlob } = options;
  assertNotAborted(signal);
  const fingerprint = folder?.key ?? (await fingerprintFile(file, signal));
  const pending = await store.list(transport.accountId);
  const previous = pending.find(
    (item) => item.fingerprint === fingerprint && item.folder?.id === folder?.id,
  );
  let checkpoint =
    previous ??
    checkpointSchema.parse({
      id: crypto.randomUUID(),
      accountId: transport.accountId,
      name: file.name,
      size: file.size,
      mimeType: file.type,
      lastModified: file.lastModified,
      fingerprint,
      chunkSize: options.chunkSize ?? DEFAULT_CHUNK_SIZE,
      createdAt: new Date().toISOString(),
      parts: [],
      ...(folder ? { folder } : {}),
    });
  const ranges = planChunks(file.size, checkpoint.chunkSize);
  // Validate even empty files and file names before making any cloud writes.
  fileNameSchema.parse(file.name);
  await store.put(checkpoint);

  if (previous) {
    const committed = await transport.findBackup(checkpoint.id, signal);
    if (committed) {
      const manifest = await verifyCommittedBackup(committed, file, checkpoint, transport, options);
      await store.remove(checkpoint.id);
      return { entry: committed, manifest };
    }
  }

  for (const range of ranges) {
    assertNotAborted(signal);
    const progress = {
      name: file.name,
      completedBytes: range.start,
      totalBytes: file.size,
      part: range.index + 1,
      partCount: ranges.length,
    };
    onProgress({ ...progress, stage: 'hashing' });
    const data = file.slice(range.start, range.end);
    const digest = await hash(data, signal);
    const request = {
      uploadId: checkpoint.id,
      ...(folder ? { folderId: folder.id } : {}),
      index: range.index,
      size: range.size,
      sha256: digest,
      signal,
    };
    const saved = checkpoint.parts[range.index];
    if (saved) {
      if (saved.sha256 !== digest) {
        throw new BackupError(
          'CHECKSUM',
          'Исходный файл изменился. Начните отдельную резервную копию.',
        );
      }
      if (!(await transport.hasPart(saved.messageId, request))) {
        throw new BackupError(
          'MISSING_PART',
          'Часть незавершённой копии отсутствует или изменилась в Telegram. Забудьте прогресс в разделе «Передачи» и запустите копирование снова.',
        );
      }
      continue;
    }

    // A successful send may have been interrupted before its checkpoint was persisted.
    const recovered = previous ? await transport.findPart(request) : undefined;
    if (!recovered) {
      onProgress({ ...progress, stage: 'uploading' });
    }
    const part =
      recovered ??
      (await transport.uploadPart({
        ...request,
        data,
        onProgress(uploaded) {
          onProgress({
            ...progress,
            stage: 'uploading',
            completedBytes: range.start + Math.min(range.size, uploaded),
          });
        },
      }));
    checkpoint = checkpointSchema.parse({ ...checkpoint, parts: [...checkpoint.parts, part] });
    // Persist a completed send even if the user just pressed pause.
    await store.put(checkpoint);
  }

  assertNotAborted(signal);
  const manifest = manifestSchema.parse({
    format: 'cloud-tg',
    version: 1,
    id: checkpoint.id,
    name: checkpoint.name,
    size: checkpoint.size,
    mimeType: checkpoint.mimeType,
    lastModified: checkpoint.lastModified,
    createdAt: checkpoint.createdAt,
    chunkSize: checkpoint.chunkSize,
    parts: checkpoint.parts,
    ...(folder ? { folder } : {}),
  });
  onProgress({
    stage: 'committing',
    name: file.name,
    completedBytes: file.size,
    totalBytes: file.size,
    part: ranges.length,
    partCount: ranges.length,
  });
  const entry = await transport.commitBackup(manifest, signal);
  await store.remove(checkpoint.id);
  return { entry, manifest };
}
