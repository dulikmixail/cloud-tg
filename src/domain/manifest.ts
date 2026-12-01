import { z } from 'zod';

import { MAX_CHUNK_SIZE, MAX_MANIFEST_SIZE, MAX_PARTS } from './constants';
import { BackupError } from './errors';

export const byteSize = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const messageIdSchema = z.number().int().positive().max(2_147_483_647);
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
export const fileNameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (name) => !/[\u0000-\u001f\u007f/\\]/u.test(name) && name !== '.' && name !== '..',
    'Unsafe file name',
  );

export const folderFileOriginSchema = z
  .strictObject({ id: z.uuid(), key: sha256Schema })
  .readonly();

export const partSchema = z
  .strictObject({
    index: z
      .number()
      .int()
      .nonnegative()
      .max(MAX_PARTS - 1),
    size: byteSize.positive().max(MAX_CHUNK_SIZE),
    messageId: messageIdSchema,
    sha256: sha256Schema,
  })
  .readonly();

export const metadataSchema = z
  .strictObject({
    id: z.uuid(),
    name: fileNameSchema,
    size: byteSize,
    createdAt: z.iso.datetime(),
    partCount: z.number().int().nonnegative().max(MAX_PARTS),
    folder: folderFileOriginSchema.optional(),
  })
  .readonly();

export const manifestSchema = z
  .strictObject({
    format: z.literal('cloud-tg'),
    version: z.literal(1),
    id: z.uuid(),
    name: fileNameSchema,
    size: byteSize,
    mimeType: z.string().max(255),
    lastModified: byteSize,
    createdAt: z.iso.datetime(),
    chunkSize: z.number().int().positive().max(MAX_CHUNK_SIZE),
    parts: z.array(partSchema).max(MAX_PARTS).readonly(),
    folder: folderFileOriginSchema.optional(),
  })
  .superRefine((manifest, ctx) => {
    const expectedCount = Math.ceil(manifest.size / manifest.chunkSize);
    const totalSize = manifest.parts.reduce((sum, part) => sum + part.size, 0);
    const ids = new Set(manifest.parts.map((part) => part.messageId));
    const validLayout = manifest.parts.every(
      (part, index) =>
        part.index === index &&
        part.size === Math.min(manifest.chunkSize, manifest.size - index * manifest.chunkSize),
    );
    if (
      manifest.parts.length !== expectedCount ||
      totalSize !== manifest.size ||
      ids.size !== manifest.parts.length ||
      !validLayout
    ) {
      ctx.addIssue({ code: 'custom', message: 'Inconsistent part layout' });
    }
  })
  .readonly();

export const catalogEntrySchema = metadataSchema
  .unwrap()
  .extend({ messageId: messageIdSchema })
  .readonly();

export type Part = z.infer<typeof partSchema>;
export type Metadata = z.infer<typeof metadataSchema>;
export type Manifest = z.infer<typeof manifestSchema>;
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;
export type FolderFileOrigin = z.infer<typeof folderFileOriginSchema>;

export function matchesMetadata(actual: Metadata | undefined, expected: Metadata): boolean {
  return (
    actual?.id === expected.id &&
    actual.name === expected.name &&
    actual.size === expected.size &&
    actual.createdAt === expected.createdAt &&
    actual.partCount === expected.partCount &&
    actual.folder?.id === expected.folder?.id &&
    actual.folder?.key === expected.folder?.key
  );
}

export function sameParts(left: readonly Part[], right: readonly Part[]): boolean {
  if (left === right) {
    return true;
  }
  return (
    left.length === right.length &&
    left.every((part, index) => {
      const other = right[index];
      return (
        other?.messageId === part.messageId &&
        other.index === part.index &&
        other.size === part.size &&
        other.sha256 === part.sha256
      );
    })
  );
}

export function parseManifest(text: string): Manifest {
  if (new TextEncoder().encode(text).byteLength > MAX_MANIFEST_SIZE) {
    throw new BackupError('INVALID_DATA', 'Описание резервной копии слишком большое.');
  }
  try {
    return manifestSchema.parse(JSON.parse(text));
  } catch {
    throw new BackupError('INVALID_DATA', 'Описание резервной копии повреждено или несовместимо.');
  }
}

export function metadataFromManifest(manifest: Manifest): Metadata {
  return metadataSchema.parse({
    id: manifest.id,
    name: manifest.name,
    size: manifest.size,
    createdAt: manifest.createdAt,
    partCount: manifest.parts.length,
    ...(manifest.folder ? { folder: manifest.folder } : {}),
  });
}
