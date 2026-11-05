import { extension } from '@/components/format';

export type Filter = 'all' | 'documents' | 'images' | 'other';

export function matchesFilter(name: string, filter: Filter): boolean {
  const ext = extension(name);
  const isImage = ['png', 'jpg', 'jpeg', 'webp', 'svg', 'heic', 'gif'].includes(ext);
  const isDocument = ['md', 'txt', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'json', 'csv'].includes(
    ext,
  );
  return (
    filter === 'all' ||
    (filter === 'images' && isImage) ||
    (filter === 'documents' && isDocument) ||
    (filter === 'other' && !isImage && !isDocument)
  );
}
