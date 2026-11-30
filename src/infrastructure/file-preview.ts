import { MEBIBYTE } from '@/domain/constants';
import { assertNotAborted, BackupError } from '@/domain/errors';
import type { CatalogEntry } from '@/domain/manifest';
import type { BackupReference, BackupTransport, ByteRange, TransferProgress } from '@/domain/ports';
import { restoreBackup } from '@/domain/restore';

const AUTOMATIC_IMAGE_LIMIT = 8 * MEBIBYTE;
const IMAGE_PREVIEW_LIMIT = 32 * MEBIBYTE;
const TEXT_PREVIEW_LIMIT = MEBIBYTE;
const VIDEO_READ_LIMIT = 16 * MEBIBYTE;
const THUMBNAIL_EDGE = 320;

const IMAGE_MIME_TYPES = new Map([
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['webp', 'image/webp'],
  ['avif', 'image/avif'],
  ['gif', 'image/gif'],
  ['bmp', 'image/bmp'],
  ['heic', 'image/heic'],
  ['heif', 'image/heif'],
  ['tif', 'image/tiff'],
  ['tiff', 'image/tiff'],
]);
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'm2ts']);
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'csv', 'json', 'log']);

type PreviewFormat =
  { readonly kind: 'image' | 'text'; readonly mimeType: string } | { readonly kind: 'video' };

type PreviewSource = BackupReference & { readonly sha256?: string };

export type PreviewFile = CatalogEntry | PreviewSource;

export type LoadedFilePreview =
  | { readonly kind: 'image' | 'video'; readonly data: Blob }
  | { readonly kind: 'text'; readonly text: string };

export function previewEntry(file: PreviewFile): CatalogEntry {
  return 'backup' in file ? file.backup : file;
}

async function loadPreviewSource(
  file: PreviewFile,
  transport: BackupTransport,
  signal: AbortSignal,
): Promise<PreviewSource> {
  if ('backup' in file) {
    return file;
  }
  const { parts } = await transport.loadManifest(file, signal);
  return { backup: file, parts };
}

export function filePreviewFormat(name: string): PreviewFormat | undefined {
  const dot = name.lastIndexOf('.');
  if (dot < 0 || name.startsWith('._')) {
    return undefined;
  }
  const extension = name.slice(dot + 1).toLowerCase();
  const imageType = IMAGE_MIME_TYPES.get(extension);
  if (imageType) {
    return { kind: 'image', mimeType: imageType };
  }
  if (VIDEO_EXTENSIONS.has(extension)) {
    return { kind: 'video' };
  }
  if (TEXT_EXTENSIONS.has(extension)) {
    return { kind: 'text', mimeType: 'text/plain' };
  }
  return undefined;
}

export async function readPreviewRange(
  file: BackupReference,
  transport: Pick<BackupTransport, 'downloadPart'>,
  { start, end }: ByteRange,
  signal: AbortSignal,
): Promise<Uint8Array> {
  assertNotAborted(signal);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > file.backup.size ||
    end - start > VIDEO_READ_LIMIT
  ) {
    throw new BackupError('INVALID_DATA', 'Некорректный диапазон байтов для предпросмотра.');
  }

  const result = new Uint8Array(end - start);
  let position = 0;
  let received = 0;
  for (const part of file.parts) {
    const partStart = position;
    position += part.size;
    if (position <= start) {
      continue;
    }
    const range = {
      start: Math.max(0, start - partStart),
      end: Math.min(end, position) - partStart,
    };
    const expected = received + range.end - range.start;
    for await (const bytes of transport.downloadPart(part, signal, range)) {
      assertNotAborted(signal);
      if (received + bytes.byteLength > expected) {
        throw new BackupError('INVALID_DATA', 'Получено больше данных, чем запрошено.');
      }
      result.set(bytes, received);
      received += bytes.byteLength;
    }
    assertNotAborted(signal);
    if (received !== expected) {
      throw new BackupError('INVALID_DATA', 'Видео прочитано не полностью.');
    }
    if (position >= end) {
      return result;
    }
  }
  throw new BackupError('INVALID_DATA', 'Не найдены части видео для предпросмотра.');
}

async function restorePreviewBlob(
  file: PreviewSource,
  transport: BackupTransport,
  mimeType: string,
  signal: AbortSignal,
  onProgress: (progress: TransferProgress) => void = () => undefined,
): Promise<Blob> {
  const buffers: Array<Uint8Array<ArrayBuffer>> = [];
  await restoreBackup(
    { name: file.backup.name, size: file.backup.size, parts: file.parts },
    transport,
    {
      write(bytes): Promise<void> {
        buffers.push(new Uint8Array(bytes));
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
      abort(): Promise<void> {
        buffers.length = 0;
        return Promise.resolve();
      },
    },
    { signal, onProgress, ...(file.sha256 === undefined ? {} : { expectedSha256: file.sha256 }) },
  );
  return new Blob(buffers, { type: mimeType });
}

function canvasBlob(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Blob> {
  const type = 'image/webp';
  const quality = 0.85;
  if ('convertToBlob' in canvas) {
    return canvas.convertToBlob({ type, quality });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new BackupError('BROWSER', 'Не удалось создать миниатюру.'));
        }
      },
      type,
      quality,
    );
  });
}

function previewDimensions(width: number, height: number, edge: number): [number, number] {
  const scale = Math.min(1, edge / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

async function videoFrame(
  file: BackupReference,
  transport: BackupTransport,
  edge: number,
  signal: AbortSignal,
): Promise<Blob> {
  assertNotAborted(signal);
  const { ALL_FORMATS, CanvasSink, CustomSource, Input } = await import('mediabunny');
  assertNotAborted(signal);
  const controller = new AbortController();
  const reading = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(30_000)]);
  let requested = 0;
  const input = new Input({
    formats: ALL_FORMATS,
    source: new CustomSource({
      getSize: (): number => file.backup.size,
      maxCacheSize: 8 * MEBIBYTE,
      prefetchProfile: 'fileSystem',
      handleUnhandledError(): void {
        // Speculative reads can fail while the decoder already has the bytes it requested.
      },
      read(start, end): Promise<Uint8Array> {
        requested += end - start;
        if (requested > VIDEO_READ_LIMIT) {
          throw new BackupError('LIMIT', 'Для кадра требуется слишком много данных видео.');
        }
        return readPreviewRange(file, transport, { start, end }, reading);
      },
    }),
  });
  const dispose = (): void => {
    input.dispose();
  };
  reading.addEventListener('abort', dispose, { once: true });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) {
      throw new BackupError('BROWSER', 'Браузер не поддерживает этот формат видео.');
    }
    const [width, height] = previewDimensions(
      await track.getDisplayWidth(),
      await track.getDisplayHeight(),
      edge,
    );
    const sink = new CanvasSink(track, { width, height, fit: 'contain' });
    const frame = await sink.getCanvas(await track.getFirstTimestamp());
    if (!frame) {
      throw new BackupError('INVALID_DATA', 'В видео не найден кадр для предпросмотра.');
    }
    return await canvasBlob(frame.canvas);
  } finally {
    reading.removeEventListener('abort', dispose);
    controller.abort();
    input.dispose();
  }
}

export async function loadFileThumbnail(
  file: PreviewFile,
  transport: BackupTransport,
  signal: AbortSignal,
): Promise<Blob | undefined> {
  assertNotAborted(signal);
  const { name, size } = previewEntry(file);
  const format = filePreviewFormat(name);
  if (format?.kind === 'video') {
    const source = await loadPreviewSource(file, transport, signal);
    return videoFrame(source, transport, THUMBNAIL_EDGE, signal);
  }
  if (format?.kind !== 'image' || size > AUTOMATIC_IMAGE_LIMIT) {
    return undefined;
  }
  const source = await loadPreviewSource(file, transport, signal);
  const image = await restorePreviewBlob(source, transport, format.mimeType, signal);
  const bitmap = await createImageBitmap(image);
  try {
    assertNotAborted(signal);
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = previewDimensions(bitmap.width, bitmap.height, THUMBNAIL_EDGE);
    const context = canvas.getContext('2d');
    if (!context) {
      return undefined;
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await canvasBlob(canvas);
  } finally {
    bitmap.close();
  }
}

export async function loadFilePreview(
  file: PreviewFile,
  transport: BackupTransport,
  signal: AbortSignal,
  onProgress: (progress: TransferProgress) => void,
): Promise<LoadedFilePreview> {
  const { name, size } = previewEntry(file);
  const format = filePreviewFormat(name);
  if (!format) {
    throw new BackupError('BROWSER', 'Предпросмотр этого формата недоступен.');
  }
  if (format.kind === 'video') {
    const source = await loadPreviewSource(file, transport, signal);
    return { kind: 'video', data: await videoFrame(source, transport, 1024, signal) };
  }
  if (size > (format.kind === 'image' ? IMAGE_PREVIEW_LIMIT : TEXT_PREVIEW_LIMIT)) {
    throw new BackupError('LIMIT', 'Файл слишком большой для предпросмотра. Скачайте оригинал.');
  }
  const source = await loadPreviewSource(file, transport, signal);
  const data = await restorePreviewBlob(source, transport, format.mimeType, signal, onProgress);
  return format.kind === 'text'
    ? { kind: 'text', text: await data.text() }
    : { kind: 'image', data };
}
