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
  Trash2,
  Video,
} from 'lucide-react';
import type { JSX } from 'react';

import type { CatalogEntry } from '@/domain/manifest';
import { filePreviewFormat } from '@/infrastructure/file-preview';

import type { ThumbnailLoader } from './file-preview';
import { FileThumbnail } from './file-preview';
import { extension, formatBytes, formatDate } from './format';

interface FileTableProps {
  readonly entries: readonly CatalogEntry[];
  readonly busy: boolean;
  readonly selectedIds: ReadonlySet<string>;
  readonly loadThumbnail: ThumbnailLoader;
  readonly onToggleSelected: (id: string) => void;
  readonly onToggleAll: () => void;
  readonly onPreview: (entry: CatalogEntry) => void;
  readonly onRestore: (entry: CatalogEntry) => void;
  readonly onExport: (entry: CatalogEntry) => void;
  readonly onDelete: (entry: CatalogEntry) => void;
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

function FileName({
  entry,
  loadThumbnail,
  onPreview,
}: Pick<FileTableProps, 'loadThumbnail' | 'onPreview'> & {
  readonly entry: CatalogEntry;
}): JSX.Element {
  const { name, folder, partCount } = entry;
  const kind = filePreviewFormat(name)?.kind;
  const details = (
    <span className="file-name-details">
      <strong title={name}>{name}</strong>
      <span>
        {folder ? 'Бэкап папки · ' : ''}
        {partCount === 1 ? '1 часть' : `${String(partCount)} частей`}
      </span>
    </span>
  );

  return kind === 'image' || kind === 'video' ? (
    <button
      type="button"
      className="file-preview-button"
      aria-label={`Открыть ${name}`}
      aria-haspopup="dialog"
      onClick={() => {
        onPreview(entry);
      }}
    >
      <FileThumbnail file={entry} kind={kind} load={loadThumbnail} />
      {details}
    </button>
  ) : (
    <>
      <FileIcon name={name} />
      {details}
    </>
  );
}

export function FileTable({
  entries,
  busy,
  selectedIds,
  loadThumbnail,
  onToggleSelected,
  onToggleAll,
  onPreview,
  onRestore,
  onExport,
  onDelete,
}: FileTableProps): JSX.Element {
  const deletable = entries.filter((entry) => !entry.folder);
  return (
    <div className="table-scroll">
      <table className="file-table">
        <thead>
          <tr>
            <th scope="col">
              <label className="select-all-label">
                <input
                  type="checkbox"
                  aria-label="Выбрать все видимые файлы"
                  checked={
                    deletable.length > 0 && deletable.every((entry) => selectedIds.has(entry.id))
                  }
                  disabled={busy || deletable.length === 0}
                  onChange={onToggleAll}
                />
                Название
              </label>
            </th>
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
            <tr
              key={entry.id}
              className={selectedIds.has(entry.id) ? 'file-row-selected' : undefined}
            >
              <td>
                <div className="file-name-cell">
                  <input
                    type="checkbox"
                    aria-label={`Выбрать ${entry.name}`}
                    checked={selectedIds.has(entry.id)}
                    disabled={busy || Boolean(entry.folder)}
                    onChange={() => {
                      onToggleSelected(entry.id);
                    }}
                  />
                  <FileName entry={entry} loadThumbnail={loadThumbnail} onPreview={onPreview} />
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
                  <button
                    type="button"
                    className="icon-button delete-action"
                    aria-label={`Удалить ${entry.name}`}
                    title={entry.folder ? 'Файл входит в бэкап папки' : 'Удалить копию'}
                    disabled={busy || Boolean(entry.folder)}
                    onClick={() => {
                      onDelete(entry);
                    }}
                  >
                    <Trash2 size={17} aria-hidden="true" />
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
