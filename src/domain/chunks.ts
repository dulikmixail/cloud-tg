import { MAX_CHUNK_SIZE, MAX_PARTS } from './constants';
import { BackupError } from './errors';

export interface ChunkRange {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly size: number;
}

export function planChunks(size: number, chunkSize: number): readonly ChunkRange[] {
  if (
    !Number.isSafeInteger(size) ||
    size < 0 ||
    !Number.isSafeInteger(chunkSize) ||
    chunkSize <= 0 ||
    chunkSize > MAX_CHUNK_SIZE
  ) {
    throw new BackupError('INVALID_DATA', 'Некорректный размер файла или части.');
  }
  const count = Math.ceil(size / chunkSize);
  if (count > MAX_PARTS) {
    throw new BackupError(
      'LIMIT',
      `Для одного файла поддерживается до ${String(MAX_PARTS)} частей.`,
    );
  }
  return Array.from({ length: count }, (_, index) => {
    const start = index * chunkSize;
    const end = Math.min(size, start + chunkSize);
    return { index, start, end, size: end - start };
  });
}
