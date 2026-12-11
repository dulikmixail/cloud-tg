import { z } from 'zod';

import { MAX_FOLDER_MANIFEST_SIZE, MAX_PARTS } from './constants';
import { BackupError } from './errors';
import { hashText } from './hashing';
import {
  byteSize,
  catalogEntrySchema,
  fileNameSchema,
  matchesMetadata,
  messageIdSchema,
  partSchema,
  sameParts,
  sha256Schema,
} from './manifest';

export const relativePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => path.split('/').every((name) => fileNameSchema.safeParse(name).success));

export const folderMetadataSchema = z.strictObject({
  id: z.uuid(),
  name: fileNameSchema,
  createdAt: z.iso.datetime(),
  fileCount: z.number().int().nonnegative().nullable(),
});

export const folderCatalogEntrySchema = folderMetadataSchema
  .extend({ messageId: messageIdSchema })
  .readonly();

export const folderFileSchema = z
  .strictObject({
    path: relativePathSchema,
    sha256: sha256Schema,
    lastModified: byteSize,
    backup: catalogEntrySchema,
    parts: z.array(partSchema).max(MAX_PARTS).readonly(),
  })
  .refine(({ path, backup, parts, sha256 }) => {
    const folder = backup.folder;
    return (
      folder !== undefined &&
      backup.name === path.split('/').at(-1) &&
      folder.key === folderFileKey(folder.id, path, sha256) &&
      parts.length === backup.partCount &&
      parts.reduce((total, part) => total + part.size, 0) === backup.size &&
      new Set([backup.messageId, ...parts.map((part) => part.messageId)]).size ===
        parts.length + 1 &&
      parts.every((part, index) => part.index === index)
    );
  }, 'Inconsistent folder file references')
  .readonly();

export const folderManifestSchema = z
  .strictObject({
    format: z.literal('cloud-tg-folder'),
    version: z.literal(1),
    id: z.uuid(),
    name: fileNameSchema,
    createdAt: z.iso.datetime(),
    status: z.enum(['draft', 'complete']),
    directories: z.array(relativePathSchema).readonly(),
    files: z.array(folderFileSchema).readonly(),
  })
  .refine((manifest) => {
    if (manifest.status === 'draft') {
      return manifest.directories.length === 0 && manifest.files.length === 0;
    }
    const directories = new Set(manifest.directories);
    const paths = new Set(directories);
    const messageIds = new Set<number>();
    const parentExists = (path: string): boolean => {
      const parent = parentDirectoryPath(path);
      return parent === '' || directories.has(parent);
    };
    if (
      directories.size !== manifest.directories.length ||
      !manifest.directories.every(parentExists)
    ) {
      return false;
    }
    return manifest.files.every(({ path, backup, parts }) => {
      if (
        backup.folder?.id !== manifest.id ||
        paths.has(path) ||
        !parentExists(path) ||
        messageIds.has(backup.messageId)
      ) {
        return false;
      }
      paths.add(path);
      messageIds.add(backup.messageId);
      return parts.every((part) => {
        if (messageIds.has(part.messageId)) {
          return false;
        }
        messageIds.add(part.messageId);
        return true;
      });
    });
  }, 'Inconsistent folder tree or file references')
  .readonly();

export type FolderMetadata = z.infer<typeof folderMetadataSchema>;
export type FolderCatalogEntry = z.infer<typeof folderCatalogEntrySchema>;
export type FolderFile = z.infer<typeof folderFileSchema>;
export type FolderManifest = z.infer<typeof folderManifestSchema>;

export function sameFolderContents(previous: FolderManifest, current: FolderManifest): boolean {
  return (
    previous.directories.length === current.directories.length &&
    previous.directories.every((path, index) => path === current.directories[index]) &&
    previous.files.length === current.files.length &&
    previous.files.every((file, index) => {
      const other = current.files[index];
      return (
        other?.path === file.path &&
        other.sha256 === file.sha256 &&
        other.lastModified === file.lastModified &&
        other.backup.messageId === file.backup.messageId &&
        matchesMetadata(other.backup, file.backup) &&
        sameParts(other.parts, file.parts)
      );
    })
  );
}

export function parentDirectoryPath(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

export function folderFileKey(folderId: string, path: string, sha256: string): string {
  return hashText(JSON.stringify([folderId, path, sha256]));
}

export function isNewerFolderEntry(
  entry: FolderCatalogEntry,
  current: FolderCatalogEntry,
): boolean {
  const draft = entry.fileCount === null;
  const currentDraft = current.fileCount === null;
  return draft === currentDraft ? entry.messageId > current.messageId : !draft;
}

export function folderMetadata(manifest: FolderManifest): FolderMetadata {
  return {
    id: manifest.id,
    name: manifest.name,
    createdAt: manifest.createdAt,
    fileCount: manifest.status === 'complete' ? manifest.files.length : null,
  };
}

export function serializeFolderManifest(manifest: FolderManifest): string {
  const json = JSON.stringify(folderManifestSchema.parse(manifest));
  if (new TextEncoder().encode(json).byteLength > MAX_FOLDER_MANIFEST_SIZE) {
    throw new BackupError('LIMIT', 'Описание папки слишком большое. Выберите отдельные подпапки.');
  }
  return json;
}

export function parseFolderManifest(text: string, entry: FolderCatalogEntry): FolderManifest {
  try {
    if (new TextEncoder().encode(text).byteLength > MAX_FOLDER_MANIFEST_SIZE) {
      throw new Error('Folder manifest too large');
    }
    const manifest = folderManifestSchema.parse(JSON.parse(text));
    const metadata = folderMetadata(manifest);
    if (
      metadata.id === entry.id &&
      metadata.name === entry.name &&
      metadata.createdAt === entry.createdAt &&
      metadata.fileCount === entry.fileCount
    ) {
      return manifest;
    }
  } catch {
    // JSON, schema and size failures all make this snapshot unusable.
  }
  throw new BackupError('INVALID_DATA', 'Описание папки повреждено или не совпадает с каталогом.');
}
