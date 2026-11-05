import {
  ArrowDownToLine,
  Braces,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileText,
  Music2,
  ShieldCheck,
  Video,
} from 'lucide-react';
import type { JSX } from 'react';

import type { CatalogEntry } from '@/domain/manifest';

import { extension, formatBytes, formatDate } from './format';

interface FileTableProps {
  readonly entries: readonly CatalogEntry[];
  readonly busy: boolean;
  readonly onRestore: (entry: CatalogEntry) => void;
  readonly onExport: (entry: CatalogEntry) => void;
}

export function FileIcon({ name }: { readonly name: string }): JSX.Element {
  const ext = extension(name);
  if (['zip', 'rar', '7z', 'gz', 'tar'].includes(ext)) {
    return (
      <span className="file-icon file-icon-amber">
        <FileArchive aria-hidden="true" />
      </span>
    );
  }
  if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'heic'].includes(ext)) {
    return (
      <span className="file-icon file-icon-rose">
        <FileImage aria-hidden="true" />
      </span>
    );
  }
  if (['mp4', 'mov', 'mkv', 'webm'].includes(ext)) {
    return (
      <span className="file-icon file-icon-purple">
        <Video aria-hidden="true" />
      </span>
    );
  }
  if (['mp3', 'wav', 'flac', 'ogg'].includes(ext)) {
    return (
      <span className="file-icon file-icon-purple">
        <Music2 aria-hidden="true" />
      </span>
    );
  }
  if (['json', 'ts', 'js', 'html', 'css'].includes(ext)) {
    return (
      <span className="file-icon file-icon-green">
        <FileCode2 aria-hidden="true" />
      </span>
    );
  }
  if (['md', 'txt', 'pdf', 'doc', 'docx'].includes(ext)) {
    return (
      <span className="file-icon file-icon-blue">
        <FileText aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="file-icon">
      <File aria-hidden="true" />
    </span>
  );
}

export function FileTable({ entries, busy, onRestore, onExport }: FileTableProps): JSX.Element {
  return (
    <div className="table-scroll">
      <table className="file-table">
        <thead>
          <tr>
            <th scope="col">Название</th>
            <th scope="col">Размер</th>
            <th scope="col">Добавлен</th>
            <th scope="col">Статус</th>
            <th scope="col">
              <span className="sr-only">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              <td>
                <div className="file-name-cell">
                  <FileIcon name={entry.name} />
                  <div>
                    <strong title={entry.name}>{entry.name}</strong>
                    <span>
                      {entry.partCount === 1 ? '1 часть' : `${String(entry.partCount)} частей`}
                    </span>
                  </div>
                </div>
              </td>
              <td className="muted">{formatBytes(entry.size)}</td>
              <td className="muted date-cell">{formatDate(entry.createdAt)}</td>
              <td>
                <span className="status-pill">
                  <ShieldCheck size={13} aria-hidden="true" />
                  Сохранён
                </span>
              </td>
              <td>
                <div className="row-actions">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Скачать описание ${entry.name}`}
                    title="Скачать описание копии"
                    disabled={busy}
                    onClick={() => {
                      onExport(entry);
                    }}
                  >
                    <Braces size={17} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-button download-action"
                    aria-label={`Восстановить ${entry.name}`}
                    title="Восстановить файл"
                    disabled={busy}
                    onClick={() => {
                      onRestore(entry);
                    }}
                  >
                    <ArrowDownToLine size={18} aria-hidden="true" />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
