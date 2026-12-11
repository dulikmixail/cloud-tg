import { z } from 'zod';

import { MAX_CHUNK_SIZE, MAX_PARTS } from './constants';
import type { FolderCatalogEntry, FolderFile, FolderManifest } from './folder-manifest';
import type { CatalogEntry, Manifest, Part } from './manifest';
import { folderFileOriginSchema, partSchema } from './manifest';
import type { DeletionScope, DeletionWait, PreparedDeletion } from './storage-deletion';

export const checkpointSchema = z
  .strictObject({
    id: z.uuid(),
    accountId: z.string().min(1).max(64),
    name: z.string().min(1).max(255),
    size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    mimeType: z.string().max(255),
    lastModified: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
    chunkSize: z.number().int().positive().max(MAX_CHUNK_SIZE),
    createdAt: z.iso.datetime(),
    parts: z.array(partSchema).max(MAX_PARTS).readonly(),
    folder: folderFileOriginSchema.optional(),
  })
  .superRefine((checkpoint, ctx) => {
    const count = Math.ceil(checkpoint.size / checkpoint.chunkSize);
    const valid =
      count <= MAX_PARTS &&
      checkpoint.parts.length <= count &&
      new Set(checkpoint.parts.map((part) => part.messageId)).size === checkpoint.parts.length &&
      checkpoint.parts.every(
        (part, index) =>
          part.index === index &&
          part.size ===
            Math.min(checkpoint.chunkSize, checkpoint.size - index * checkpoint.chunkSize),
      );
    if (!valid) {
      ctx.addIssue({ code: 'custom', message: 'Invalid checkpoint layout' });
    }
  })
  .readonly();

export type Checkpoint = z.infer<typeof checkpointSchema>;

export interface CheckpointInspection {
  readonly valid: readonly Checkpoint[];
  readonly corrupt: ReadonlyArray<{ readonly id: string }>;
}

export interface FolderProgressScope {
  readonly accountId: string;
  readonly folderId: string;
  readonly baseMessageId: number;
}

export interface FolderFileCheckpoint extends FolderProgressScope {
  readonly file: FolderFile;
}

export interface CheckpointStore {
  list(accountId: string): Promise<readonly Checkpoint[]>;
  inspect(accountId: string): Promise<CheckpointInspection>;
  put(checkpoint: Checkpoint): Promise<void>;
  remove(id: string): Promise<void>;
  listFolderFiles(scope: FolderProgressScope): Promise<readonly FolderFile[]>;
  putFolderFile(checkpoint: FolderFileCheckpoint): Promise<void>;
  clearFolderFiles(accountId: string, folderId?: string): Promise<void>;
}

export interface UploadPartRequest {
  readonly uploadId: string;
  readonly folderId?: string;
  readonly index: number;
  readonly data: Blob;
  readonly sha256: string;
  readonly signal: AbortSignal;
  readonly onProgress: (uploaded: number) => void;
}

export interface FindPartRequest {
  readonly uploadId: string;
  readonly folderId?: string;
  readonly index: number;
  readonly size: number;
  readonly sha256: string;
  readonly signal: AbortSignal;
}

export interface BackupReference {
  readonly backup: CatalogEntry;
  readonly parts: readonly Part[];
}

export interface ByteRange {
  readonly start: number;
  /** Exclusive byte offset. */
  readonly end: number;
}

export interface BackupTransport {
  readonly accountId: string;
  listBackups(signal: AbortSignal, folderId?: string): Promise<readonly CatalogEntry[]>;
  findBackup(uploadId: string, signal: AbortSignal): Promise<CatalogEntry | undefined>;
  uploadPart(request: UploadPartRequest): Promise<Part>;
  findPart(request: FindPartRequest): Promise<Part | undefined>;
  hasPart(messageId: number, request: FindPartRequest): Promise<boolean>;
  commitBackup(manifest: Manifest, signal: AbortSignal): Promise<CatalogEntry>;
  loadManifest(entry: CatalogEntry, signal: AbortSignal): Promise<Manifest>;
  deleteBackup(entry: CatalogEntry, signal: AbortSignal): Promise<void>;
  prepareDeletion(
    scope: DeletionScope,
    checkpoints: readonly Checkpoint[],
    signal: AbortSignal,
    onWait?: DeletionWait,
  ): Promise<PreparedDeletion>;
  downloadPart(part: Part, signal: AbortSignal, range?: ByteRange): AsyncIterable<Uint8Array>;
  listFolders(signal: AbortSignal): Promise<readonly FolderCatalogEntry[]>;
  loadFolderManifest(entry: FolderCatalogEntry, signal: AbortSignal): Promise<FolderManifest>;
  commitFolder(manifest: FolderManifest, signal: AbortSignal): Promise<FolderCatalogEntry>;
  availableBackups(
    references: readonly BackupReference[],
    signal: AbortSignal,
  ): Promise<ReadonlySet<number>>;
}

/** close commits the file; abort must discard any unverified partial output. */
export interface DownloadSink {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface TransferProgress {
  readonly stage: 'hashing' | 'uploading' | 'committing' | 'downloading';
  readonly name: string;
  readonly completedBytes: number;
  readonly totalBytes: number;
  readonly part: number;
  readonly partCount: number;
}
