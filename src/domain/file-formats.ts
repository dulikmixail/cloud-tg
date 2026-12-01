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

const DOCUMENT_EXTENSIONS = new Set([
  'md',
  'txt',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'json',
  'csv',
]);

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function fileCategory(extension: string): 'images' | 'documents' | 'other' {
  if (IMAGE_MIME_TYPES.has(extension) || extension === 'svg') {
    return 'images';
  }
  return DOCUMENT_EXTENSIONS.has(extension) ? 'documents' : 'other';
}

export function isVideoExtension(extension: string): boolean {
  return VIDEO_EXTENSIONS.has(extension);
}

export function filePreviewFormat(name: string): PreviewFormat | undefined {
  if (name.startsWith('._')) {
    return undefined;
  }
  const extension = fileExtension(name);
  const imageType = IMAGE_MIME_TYPES.get(extension);
  if (imageType) {
    return { kind: 'image', mimeType: imageType };
  }
  if (isVideoExtension(extension)) {
    return { kind: 'video' };
  }
  if (TEXT_EXTENSIONS.has(extension)) {
    return { kind: 'text', mimeType: 'text/plain' };
  }
  return undefined;
}
