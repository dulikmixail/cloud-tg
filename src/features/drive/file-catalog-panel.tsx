import { FolderClosed, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import type { JSX } from 'react';
import { useMemo, useRef, useState } from 'react';

import { DeleteDialog } from '@/components/delete-dialog';
import { createThumbnailLoader, FilePreviewDialog } from '@/components/file-preview';
import { FileTable } from '@/components/file-table';
import { Pagination } from '@/components/pagination';
import { fileCategory, fileExtension } from '@/domain/file-formats';
import type { CatalogEntry } from '@/domain/manifest';
import type { BackupTransport } from '@/domain/ports';

const FILES_PER_PAGE = 25;
const nameOrder = new Intl.Collator('ru');
const filters = [
  ['all', 'Все'],
  ['documents', 'Документы'],
  ['images', 'Изображения'],
  ['other', 'Другие'],
] as const;
type Filter = (typeof filters)[number][0];

interface FileCatalogProps {
  readonly visible: boolean;
  readonly entries: readonly CatalogEntry[];
  readonly transport: BackupTransport;
  readonly busy: boolean;
  readonly loading: boolean;
  readonly onRefresh: () => void;
  readonly onRestore: (entry: CatalogEntry) => void;
  readonly onExport: (entry: CatalogEntry) => void;
  readonly onDelete: (entries: readonly CatalogEntry[]) => void;
}

export function FileCatalogPanel({
  visible,
  entries,
  transport,
  busy,
  loading,
  onRefresh,
  onRestore,
  onExport,
  onDelete,
}: FileCatalogProps): JSX.Element | null {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState('newest');
  const [requestedPage, setPage] = useState(0);
  const [previewFile, setPreviewFile] = useState<CatalogEntry>();
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [deleteTargets, setDeleteTargets] = useState<readonly CatalogEntry[] | undefined>(
    undefined,
  );
  const filesHeading = useRef<HTMLHeadingElement>(null);
  const loadThumbnail = useMemo(() => createThumbnailLoader(transport), [transport]);
  const filteredEntries = useMemo(() => {
    if (!visible) {
      return [];
    }
    const search = query.toLocaleLowerCase('ru');
    const matches = entries.filter(
      (entry) =>
        entry.name.toLocaleLowerCase('ru').includes(search) &&
        (filter === 'all' || fileCategory(fileExtension(entry.name)) === filter),
    );
    switch (sort) {
      case 'name':
        return matches.sort((a, b) => nameOrder.compare(a.name, b.name));
      case 'size':
        return matches.sort((a, b) => b.size - a.size);
      default:
        return matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
  }, [visible, entries, query, filter, sort]);
  const pageCount = Math.max(1, Math.ceil(filteredEntries.length / FILES_PER_PAGE));
  const page = Math.min(requestedPage, pageCount - 1);
  if (visible && page !== requestedPage) {
    setPage(page);
  }
  const pageStart = page * FILES_PER_PAGE;
  const visibleEntries = filteredEntries.slice(pageStart, pageStart + FILES_PER_PAGE);
  const selectedEntries = useMemo(
    () => entries.filter((entry) => !entry.folder && selectedIds.has(entry.id)),
    [entries, selectedIds],
  );

  function toggleSelected(id: string): void {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function toggleAllVisible(): void {
    const deletable = visibleEntries.filter((entry) => !entry.folder);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (deletable.every((entry) => next.has(entry.id))) {
        deletable.forEach((entry) => next.delete(entry.id));
      } else {
        deletable.forEach((entry) => next.add(entry.id));
      }
      return next;
    });
  }

  if (!visible) {
    return null;
  }

  return (
    <>
      <section className="files-panel">
        <div className="files-toolbar">
          <div className="section-heading">
            <h2 ref={filesHeading} tabIndex={-1}>
              Все файлы
            </h2>
            <span className="count-badge">{entries.length}</span>
          </div>
          <div className="toolbar-controls">
            <label className="search-field">
              <Search size={16} aria-hidden="true" />
              <span className="sr-only">Поиск файлов</span>
              <input
                placeholder="Найти файл…"
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setPage(0);
                }}
              />
            </label>
            <button
              type="button"
              className="icon-button"
              aria-label="Обновить список из Telegram"
              title="Обновить каталог"
              disabled={busy || loading}
              onClick={onRefresh}
            >
              <RefreshCw
                size={17}
                className={loading ? 'spinning' : undefined}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>
        <div className="filter-row">
          <div className="filter-tabs" role="group" aria-label="Тип файлов">
            {filters.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                className={filter === value ? 'filter-tab selected' : 'filter-tab'}
                onClick={() => {
                  if (filter !== value) {
                    setFilter(value);
                    setPage(0);
                  }
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="sort-field">
            <span className="sr-only">Сортировка</span>
            <select
              value={sort}
              onChange={(event) => {
                setSort(event.currentTarget.value);
                setPage(0);
              }}
            >
              <option value="newest">Сначала новые</option>
              <option value="name">По названию</option>
              <option value="size">По размеру</option>
            </select>
          </label>
        </div>
        {selectedEntries.length > 0 && (
          <div className="bulk-actions">
            <span>Выбрано: {selectedEntries.length}</span>
            <button
              type="button"
              className="button button-danger button-small"
              disabled={busy || loading}
              onClick={() => {
                setDeleteTargets(selectedEntries);
              }}
            >
              Удалить выбранные
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={busy || loading}
              onClick={() => {
                setSelectedIds(new Set());
              }}
            >
              Снять выбор
            </button>
          </div>
        )}
        {loading ? (
          <div className="small-empty" role="status">
            <RefreshCw className="spinning" size={25} aria-hidden="true" />
            <p>Собираем ваш каталог…</p>
          </div>
        ) : visibleEntries.length > 0 ? (
          <FileTable
            entries={visibleEntries}
            busy={busy}
            selectedIds={selectedIds}
            loadThumbnail={loadThumbnail}
            onToggleSelected={toggleSelected}
            onToggleAll={toggleAllVisible}
            onPreview={setPreviewFile}
            onRestore={onRestore}
            onExport={onExport}
            onDelete={(entry) => {
              setDeleteTargets([entry]);
            }}
          />
        ) : (
          <div className="small-empty">
            <FolderClosed size={33} aria-hidden="true" />
            <h3>{entries.length > 0 ? 'Ничего не найдено' : 'Ваш диск готов к первой копии'}</h3>
            <p>
              {entries.length > 0
                ? 'Попробуйте другое название или тип файла.'
                : 'Выберите файлы на компьютере или перетащите их сюда.'}
            </p>
          </div>
        )}
        <div className="table-footer">
          <span>
            {pageCount > 1
              ? `${String(pageStart + 1)}–${String(pageStart + visibleEntries.length)} из ${String(filteredEntries.length)} файлов`
              : `${String(filteredEntries.length)} из ${String(entries.length)} файлов`}
          </span>
          {!loading && pageCount > 1 && (
            <Pagination
              label="Страницы файлов"
              page={page}
              pageCount={pageCount}
              onChange={(nextPage) => {
                setPage(nextPage);
                filesHeading.current?.focus();
              }}
            />
          )}
          <span>
            <ShieldCheck size={13} aria-hidden="true" />
            Проверка SHA-256 при восстановлении
          </span>
        </div>
      </section>
      {previewFile && (
        <FilePreviewDialog
          file={previewFile}
          transport={transport}
          busy={busy}
          onClose={() => {
            setPreviewFile(undefined);
          }}
          onDownload={() => {
            onRestore(previewFile);
          }}
        />
      )}
      {deleteTargets && (
        <DeleteDialog
          entries={deleteTargets}
          onCancel={() => {
            setDeleteTargets(undefined);
          }}
          onConfirm={() => {
            onDelete(deleteTargets);
            setDeleteTargets(undefined);
          }}
        />
      )}
    </>
  );
}
