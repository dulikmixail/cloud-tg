import type { LucideIcon } from 'lucide-react';
import { File, FileArchive, FileCode2, FileImage, FileText, Music2, Video } from 'lucide-react';
import type { JSX } from 'react';

import { fileCategory, fileExtension, isVideoExtension } from '@/domain/file-formats';

function iconStyle(name: string): readonly [LucideIcon, string] {
  const ext = fileExtension(name);
  const category = fileCategory(ext);
  if (category === 'images') {
    return [FileImage, 'file-icon-rose'];
  }
  if (isVideoExtension(ext)) {
    return [Video, 'file-icon-purple'];
  }
  if (['zip', 'rar', '7z', 'gz', 'tar'].includes(ext)) {
    return [FileArchive, 'file-icon-amber'];
  }
  if (['mp3', 'wav', 'flac', 'ogg'].includes(ext)) {
    return [Music2, 'file-icon-purple'];
  }
  if (['json', 'ts', 'js', 'html', 'css'].includes(ext)) {
    return [FileCode2, 'file-icon-green'];
  }
  return category === 'documents' ? [FileText, 'file-icon-blue'] : [File, ''];
}

export function FileIcon({ name }: { readonly name: string }): JSX.Element {
  const [Icon, color] = iconStyle(name);
  return (
    <span className={`file-icon ${color}`.trimEnd()}>
      <Icon aria-hidden="true" />
    </span>
  );
}
