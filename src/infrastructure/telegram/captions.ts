import { z } from 'zod';

import { FOLDER_MARKER, MANIFEST_MARKER, PART_MARKER } from '@/domain/constants';
import { BackupError } from '@/domain/errors';
import type { FolderCatalogEntry, FolderMetadata } from '@/domain/folder-manifest';
import { folderCatalogEntrySchema, folderMetadataSchema } from '@/domain/folder-manifest';
import type { CatalogEntry, Metadata } from '@/domain/manifest';
import { catalogEntrySchema, metadataSchema, partSchema } from '@/domain/manifest';

const partCaptionSchema = partSchema
  .unwrap()
  .omit({ messageId: true })
  .extend({ uploadId: z.uuid(), folderId: z.uuid().optional() })
  .readonly();
export type PartCaption = z.infer<typeof partCaptionSchema>;

export function partDocumentName(uploadId: string, index: number): string {
  return `${uploadId}.part-${String(index).padStart(4, '0')}.bin`;
}

function caption(marker: string, value: unknown): string {
  const result = `${marker}\n${JSON.stringify(value)}`;
  if (new TextEncoder().encode(result).byteLength > 1024) {
    throw new BackupError('INVALID_DATA', 'Слишком длинное описание файла.');
  }
  return result;
}

export function manifestCaption(metadata: Metadata): string {
  return caption(MANIFEST_MARKER, metadataSchema.parse(metadata));
}

export function partCaption(part: PartCaption): string {
  return caption(PART_MARKER, partCaptionSchema.parse(part));
}

export function folderCaption(metadata: FolderMetadata): string {
  return caption(FOLDER_MARKER, folderMetadataSchema.parse(metadata));
}

export function parseFolderCaption(
  text: string,
  messageId: number,
): FolderCatalogEntry | undefined {
  if (!text.startsWith(`${FOLDER_MARKER}\n`)) {
    return undefined;
  }
  try {
    const metadata = folderMetadataSchema.parse(JSON.parse(text.slice(FOLDER_MARKER.length + 1)));
    return folderCatalogEntrySchema.parse({ ...metadata, messageId });
  } catch {
    return undefined;
  }
}

export function parseCatalogCaption(text: string, messageId: number): CatalogEntry | undefined {
  if (!text.startsWith(`${MANIFEST_MARKER}\n`)) {
    return undefined;
  }
  try {
    const metadata = metadataSchema.parse(JSON.parse(text.slice(MANIFEST_MARKER.length + 1)));
    return catalogEntrySchema.parse({ ...metadata, messageId });
  } catch {
    return undefined;
  }
}

export function parsePartCaption(text: string): PartCaption | undefined {
  if (!text.startsWith(`${PART_MARKER}\n`)) {
    return undefined;
  }
  try {
    return partCaptionSchema.parse(JSON.parse(text.slice(PART_MARKER.length + 1)));
  } catch {
    return undefined;
  }
}
