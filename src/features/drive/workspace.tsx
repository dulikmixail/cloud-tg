'use client';
import {
  ArrowRight,
  CloudUpload,
  FolderClosed,
  HardDrive,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { JSX } from 'react';
import { useMemo, useRef, useState } from 'react';

import type { AppSession } from '@/application/session';
import { About } from '@/components/about';
import type { Section } from '@/components/app-shell';
import { Shell } from '@/components/app-shell';
import { BrowserReadiness } from '@/components/browser-readiness';
import { DeleteDialog } from '@/components/delete-dialog';
import { createThumbnailLoader, FilePreviewDialog } from '@/components/file-preview';
import { FileTable } from '@/components/file-table';
import { formatBytes } from '@/components/format';
import { Pagination } from '@/components/pagination';
import { PendingUploads } from '@/components/pending-uploads';
import { StorageDeleteDialog } from '@/components/storage-delete-dialog';
import { TransferCard } from '@/components/transfer-card';
import { UploadLimitDialog } from '@/components/upload-limit-dialog';
import { MEMORY_DOWNLOAD_LIMIT } from '@/domain/constants';
import type { FolderCatalogEntry } from '@/domain/folder-manifest';
import type { CatalogEntry } from '@/domain/manifest';
import type { BrowserCapabilities } from '@/infrastructure/browser-capabilities';

import type { Filter } from './file-filter';
import { matchesFilter } from './file-filter';
import { FolderBackupPanel, FolderBackupStatus } from './folder-backup-panel';
import { FolderBrowser } from './folder-browser';
import { FolderRestorePanel, FolderRestoreStatus } from './folder-restore-panel';
import { useDrive } from './use-drive';

const FILES_PER_PAGE = 25;

interface WorkspaceProps {
  readonly session: AppSession;
  readonly onConnect: () => void;
  readonly onLogout: () => void;
  readonly sessionBusy?: boolean;
  readonly capabilities: BrowserCapabilities | undefined;
}

export function Workspace({
  session,
  onConnect,
  onLogout,
  sessionBusy = false,
  capabilities,
}: WorkspaceProps): JSX.Element {
  const drive = useDrive(session);
  const { state } = drive;
  const [section, setSection] = useState<Section>('files');
  const [browsedFolder, setBrowsedFolder] = useState<FolderCatalogEntry>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState('newest');
  const [requestedPage, setPage] = useState(0);
  const [previewFile, setPreviewFile] = useState<CatalogEntry>();
  const [dragging, setDragging] = useState(false);
  const [pendingUploadFiles, setPendingUploadFiles] = useState<readonly File[] | undefined>();
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [deleteTargets, setDeleteTargets] = useState<readonly CatalogEntry[] | undefined>(
    undefined,
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const filesHeading = useRef<HTMLHeadingElement>(null);
  const loadThumbnail = useMemo(
    () => createThumbnailLoader(session.transport),
    [session.transport],
  );
  const busy = state.transferring || sessionBusy;
  const folderView = section === 'files' ? browsedFolder : undefined;
  const browserReady = Boolean(
    capabilities?.secureContext &&
    capabilities.webCrypto &&
    capabilities.webLocks &&
    capabilities.indexedDB,
  );
  const canUpload = state.storageAvailable && (session.mode === 'demo' || browserReady);
  const canChooseFolder =
    canUpload && capabilities?.directoryPicker === true && !state.folderCatalog.loading;
  const usedBytes = state.entries.reduce((total, entry) => total + entry.size, 0);
  const partCount = state.entries.reduce((total, entry) => total + entry.partCount, 0);
  const entries = useMemo(() => {
    if (folderView) {
      return [];
    }
    const search = query.toLocaleLowerCase('ru');
    return state.entries
      .filter(
        (entry) =>
          entry.name.toLocaleLowerCase('ru').includes(search) && matchesFilter(entry.name, filter),
      )
      .toSorted((a, b) =>
        sort === 'name'
          ? a.name.localeCompare(b.name, 'ru')
          : sort === 'size'
            ? b.size - a.size
            : b.createdAt.localeCompare(a.createdAt),
      );
  }, [folderView, state.entries, query, filter, sort]);
  const pageCount = Math.max(1, Math.ceil(entries.length / FILES_PER_PAGE));
  const page = Math.min(requestedPage, pageCount - 1);
  if (!folderView && page !== requestedPage) {
    setPage(page);
  }
  const pageStart = page * FILES_PER_PAGE;
  const visibleEntries = entries.slice(pageStart, pageStart + FILES_PER_PAGE);
  const selectedEntries = state.entries.filter(
    (entry) => !entry.folder && selectedIds.has(entry.id),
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

  function chooseFiles(): void {
    fileInput.current?.click();
  }

  function chooseFolder(): void {
    setSection('files');
    setBrowsedFolder(undefined);
    drive.chooseFolder();
  }

  function backToFolderCatalog(): void {
    setBrowsedFolder(undefined);
    requestAnimationFrame(() => {
      document.getElementById('folder-restore-title')?.focus();
    });
  }

  function submitFiles(files: readonly File[]): void {
    if (!canUpload || files.length === 0) {
      return;
    }
    if (session.mode === 'telegram' && !capabilities?.streamingSave) {
      const oversized = files.filter((file) => file.size > MEMORY_DOWNLOAD_LIMIT);
      if (oversized.length > 0) {
        setPendingUploadFiles(files);
        return;
      }
    }
    drive.upload(files);
  }

  return (
    <Shell
      session={session}
      section={section}
      onNavigate={(nextSection) => {
        setSection(nextSection);
        if (nextSection === 'files') {
          setBrowsedFolder(undefined);
        }
      }}
      onConnect={onConnect}
      onLogout={onLogout}
      busy={busy || state.loading}
      pendingCount={state.pending.length + state.corrupt.length}
      usedBytes={usedBytes}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        className="sr-only"
        aria-label="Файлы для резервного копирования"
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (files.length > 0) {
            submitFiles(files);
          }
        }}
      />
      {session.mode === 'demo' && (
        <div className="demo-banner">
          <span>
            <Sparkles size={15} aria-hidden="true" />
            <strong>Деморежим</strong>
            <span className="demo-description">
              Файлы только в памяти вкладки · до 32 МиБ на файл
            </span>
          </span>
          <button type="button" disabled={busy} onClick={onConnect}>
            Подключить Telegram
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      {!folderView && (
        <div className="page-heading">
          <div>
            <span className="eyebrow">ВАШЕ ЛИЧНОЕ ОБЛАКО</span>
            <h1>
              {section === 'files'
                ? 'Мой диск'
                : section === 'transfers'
                  ? 'Передачи'
                  : 'Как это работает'}
              <span className="heading-dot">.</span>
            </h1>
            <p>
              {section === 'files'
                ? 'Всё важное — в одном месте.'
                : section === 'transfers'
                  ? 'Каждая часть на своём месте.'
                  : 'От первой загрузки до восстановления.'}
            </p>
          </div>
          {section !== 'about' && (
            <button
              type="button"
              className="button button-primary"
              onClick={chooseFiles}
              disabled={busy || state.loading || !canUpload}
            >
              <Plus size={18} aria-hidden="true" />
              Загрузить файлы
            </button>
          )}
        </div>
      )}
      {(state.error ?? state.notice) && (
        <div
          className={state.error ? 'message message-error' : 'message message-success'}
          role={state.error ? 'alert' : 'status'}
        >
          <span>{state.error ?? state.notice}</span>
          <button
            type="button"
            className="icon-button"
            onClick={drive.dismissMessage}
            aria-label="Закрыть уведомление"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {state.checkpointWarning && (
        <div className="message message-error" role="alert">
          <span>{state.checkpointWarning}</span>
        </div>
      )}
      {!folderView && <BrowserReadiness capabilities={capabilities} />}
      {state.deletionProgress && (
        <div className="message" role="status">
          <span>{state.deletionProgress}</span>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={drive.pause}
          >
            Остановить
          </button>
        </div>
      )}
      {state.folderProgress && (
        <FolderBackupStatus
          progress={state.folderProgress}
          transfer={state.progress}
          bytesPerSecond={state.bytesPerSecond}
          onPause={drive.pause}
        />
      )}
      {state.folderRestoreProgress && (
        <FolderRestoreStatus progress={state.folderRestoreProgress} onPause={drive.pause} />
      )}
      {state.progress && !state.folderProgress && (
        <TransferCard
          progress={state.progress}
          bytesPerSecond={state.bytesPerSecond}
          onPause={state.folderRestoreProgress ? undefined : drive.pause}
        />
      )}
      {section === 'about' ? (
        <About />
      ) : section === 'transfers' ? (
        <PendingUploads
          pending={state.pending}
          corrupt={state.corrupt}
          onChoose={chooseFiles}
          onChooseFolder={chooseFolder}
          canChooseFolder={canChooseFolder}
          onForget={drive.forgetCheckpoint}
          busy={busy || !canUpload}
        />
      ) : folderView ? (
        <FolderBrowser
          key={folderView.messageId}
          entry={folderView}
          transport={session.transport}
          busy={busy}
          onBack={backToFolderCatalog}
          onDownload={drive.restoreFolderFile}
        />
      ) : (
        <>
          <div className="stats-grid">
            <article>
              <span className="stat-icon stat-blue">
                <FolderClosed size={21} aria-hidden="true" />
              </span>
              <div>
                <span>Всего файлов</span>
                <strong>
                  {state.entries.length}
                  <small>копий</small>
                </strong>
              </div>
              <span className="stat-corner">
                <ArrowRight size={17} aria-hidden="true" />
              </span>
            </article>
            <article>
              <span className="stat-icon stat-green">
                <HardDrive size={21} aria-hidden="true" />
              </span>
              <div>
                <span>Объём копий</span>
                <strong>{formatBytes(usedBytes)}</strong>
              </div>
            </article>
            <article>
              <span className="stat-icon stat-purple">
                <ShieldCheck size={22} aria-hidden="true" />
              </span>
              <div>
                <span>Сохранено частей</span>
                <strong>
                  {partCount}
                  <small>с SHA-256</small>
                </strong>
              </div>
            </article>
          </div>
          <button
            type="button"
            className={dragging ? 'dropzone dragging' : 'dropzone'}
            onClick={chooseFiles}
            disabled={busy || state.loading || !canUpload}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => {
              setDragging(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              if (!busy && !state.loading && canUpload) {
                submitFiles(Array.from(event.dataTransfer.files));
              }
            }}
          >
            <span className="upload-cloud">
              <CloudUpload size={31} strokeWidth={1.5} aria-hidden="true" />
            </span>
            <span>
              <strong>Перетащите файлы сюда</strong>
              <span>
                или <span className="inline-link">выберите на компьютере</span>
              </span>
            </span>
            <span className="dropzone-note">
              {session.mode === 'demo'
                ? 'Демо · части по 1 МиБ'
                : 'Большие файлы разделим автоматически'}
              <ShieldCheck size={15} aria-hidden="true" />
            </span>
          </button>
          <FolderBackupPanel
            selection={state.folderSelection}
            supported={capabilities?.directoryPicker === true}
            busy={busy || state.loading || !canChooseFolder}
            demo={session.mode === 'demo'}
            onChoose={chooseFolder}
            onSelect={drive.selectFolderTarget}
            onSave={drive.saveFolder}
          />
          <FolderRestorePanel
            catalog={state.folderCatalog}
            report={state.folderRestoreReport}
            supported={capabilities?.directoryPicker}
            busy={busy}
            onRefresh={drive.refreshFolders}
            onBrowse={setBrowsedFolder}
            onRestore={drive.restoreFolder}
            onDelete={(entry) => {
              drive.prepareDeletion({ kind: 'folder', id: entry.id, name: entry.name });
            }}
          />
          <section className="files-panel">
            <div className="files-toolbar">
              <div className="section-heading">
                <h2 ref={filesHeading} tabIndex={-1}>
                  Все файлы
                </h2>
                <span className="count-badge">{state.entries.length}</span>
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
                  disabled={busy || state.loading}
                  onClick={drive.refresh}
                >
                  <RefreshCw
                    size={17}
                    className={state.loading ? 'spinning' : undefined}
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
            <div className="filter-row">
              <div className="filter-tabs" role="group" aria-label="Тип файлов">
                {(
                  [
                    ['all', 'Все'],
                    ['documents', 'Документы'],
                    ['images', 'Изображения'],
                    ['other', 'Другие'],
                  ] as const
                ).map(([value, label]) => (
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
                  disabled={busy || state.loading}
                  onClick={() => {
                    setDeleteTargets(selectedEntries);
                  }}
                >
                  Удалить выбранные
                </button>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={busy || state.loading}
                  onClick={() => {
                    setSelectedIds(new Set());
                  }}
                >
                  Снять выбор
                </button>
              </div>
            )}
            {state.loading ? (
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
                onRestore={drive.restore}
                onExport={drive.exportManifest}
                onDelete={(entry) => {
                  setDeleteTargets([entry]);
                }}
              />
            ) : (
              <div className="small-empty">
                <FolderClosed size={33} aria-hidden="true" />
                <h3>
                  {state.entries.length > 0 ? 'Ничего не найдено' : 'Ваш диск готов к первой копии'}
                </h3>
                <p>
                  {state.entries.length > 0
                    ? 'Попробуйте другое название или тип файла.'
                    : 'Выберите файлы на компьютере или перетащите их сюда.'}
                </p>
              </div>
            )}
            <div className="table-footer">
              <span>
                {pageCount > 1
                  ? `${String(pageStart + 1)}–${String(pageStart + visibleEntries.length)} из ${String(entries.length)} файлов`
                  : `${String(entries.length)} из ${String(state.entries.length)} файлов`}
              </span>
              {!state.loading && pageCount > 1 && (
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
          <div className="drive-cleanup">
            <button
              type="button"
              className="button button-secondary button-small delete-action"
              disabled={busy || state.loading || state.folderCatalog.loading}
              onClick={() => {
                drive.prepareDeletion({ kind: 'drive' });
              }}
            >
              <Trash2 size={16} aria-hidden="true" />
              Очистить диск Cloud TG
            </button>
          </div>
          {state.pending.length + state.corrupt.length > 0 && (
            <PendingUploads
              pending={state.pending}
              corrupt={state.corrupt}
              onChoose={chooseFiles}
              onChooseFolder={chooseFolder}
              canChooseFolder={canChooseFolder}
              onForget={drive.forgetCheckpoint}
              busy={busy || !canUpload}
            />
          )}
        </>
      )}
      {previewFile && (
        <FilePreviewDialog
          file={previewFile}
          transport={session.transport}
          busy={busy}
          onClose={() => {
            setPreviewFile(undefined);
          }}
          onDownload={() => {
            drive.restore(previewFile);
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
            drive.deleteBackups(deleteTargets);
            setDeleteTargets(undefined);
          }}
        />
      )}
      {state.deletionPlan && (
        <StorageDeleteDialog
          plan={state.deletionPlan}
          demo={session.mode === 'demo'}
          onCancel={drive.cancelDeletion}
          onConfirm={drive.confirmDeletion}
        />
      )}
      {pendingUploadFiles && (
        <UploadLimitDialog
          files={pendingUploadFiles.filter((file) => file.size > MEMORY_DOWNLOAD_LIMIT)}
          onCancel={() => {
            setPendingUploadFiles(undefined);
          }}
          onContinue={() => {
            const files = pendingUploadFiles;
            setPendingUploadFiles(undefined);
            drive.upload(files);
          }}
        />
      )}
    </Shell>
  );
}
