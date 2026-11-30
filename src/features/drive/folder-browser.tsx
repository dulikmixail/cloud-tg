import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  FolderClosed,
  RefreshCw,
} from 'lucide-react';
import type { JSX } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { errorMessage } from '@/application/error-message';
import { formatBytes, formatDate } from '@/components/format';
import type { FolderCatalogEntry, FolderFile, FolderManifest } from '@/domain/folder-manifest';
import { parentDirectoryPath } from '@/domain/folder-manifest';
import type { BackupTransport } from '@/domain/ports';
import { folderPreviewFormat } from '@/infrastructure/folder-preview';

import { createThumbnailLoader, FolderPreview, FolderThumbnail } from './folder-file-preview';

const PAGE_SIZE = 36;
const fileOrder = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });

type FolderItem = { readonly path: string; readonly name: string } & (
  { readonly kind: 'directory' } | { readonly kind: 'file'; readonly file: FolderFile }
);

interface FolderListing {
  readonly all: readonly FolderItem[];
  readonly visible: readonly FolderItem[];
}

function folderContents(manifest: FolderManifest): ReadonlyMap<string, FolderListing> {
  const folders = new Map<string, FolderItem[]>();
  function add(item: FolderItem): void {
    const parent = parentDirectoryPath(item.path);
    const items = folders.get(parent);
    if (items) {
      items.push(item);
    } else {
      folders.set(parent, [item]);
    }
  }

  for (const path of manifest.directories) {
    add({ kind: 'directory', path, name: path.slice(path.lastIndexOf('/') + 1) });
  }
  for (const file of manifest.files) {
    add({ kind: 'file', path: file.path, name: file.backup.name, file });
  }
  const listings = new Map<string, FolderListing>();
  for (const [path, items] of folders) {
    items.sort((a, b) => a.kind.localeCompare(b.kind) || fileOrder.compare(a.name, b.name));
    const names = new Set(items.map(({ name }) => name));
    const visible = items.filter(
      ({ kind, name }) => kind !== 'file' || !name.startsWith('._') || !names.has(name.slice(2)),
    );
    listings.set(path, { all: items, visible });
  }
  return listings;
}

interface FolderBrowserProps {
  readonly entry: FolderCatalogEntry;
  readonly transport: BackupTransport;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onDownload: (file: FolderFile) => void;
}

type BrowserState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly manifest: FolderManifest };

export function FolderBrowser({
  entry,
  transport,
  busy,
  onBack,
  onDownload,
}: FolderBrowserProps): JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<BrowserState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void transport.loadFolderManifest(entry, controller.signal).then(
      (manifest) => {
        if (!controller.signal.aborted) {
          setState(
            manifest.status === 'complete'
              ? { status: 'ready', manifest }
              : { status: 'error', message: 'Этот бэкап папки ещё не завершён.' },
          );
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ status: 'error', message: errorMessage(error) });
        }
      },
    );
    return (): void => {
      controller.abort();
    };
  }, [entry, transport, attempt]);

  return (
    <section className="folder-browser" aria-labelledby="folder-browser-title">
      <header className="folder-browser-heading">
        <div>
          <h1 id="folder-browser-title" ref={heading} tabIndex={-1}>
            {entry.name}
          </h1>
          <p className="muted">Копия от {formatDate(entry.createdAt)}</p>
        </div>
        <button type="button" className="button button-secondary" onClick={onBack}>
          <ArrowLeft size={17} aria-hidden="true" />К бэкапам
        </button>
      </header>
      {state.status === 'loading' && (
        <div className="folder-browser-status" role="status">
          <RefreshCw size={18} className="spinning" aria-hidden="true" />
          Загружаем содержимое папки…
        </div>
      )}
      {state.status === 'error' && (
        <div className="folder-browser-status" role="alert">
          <p>Не удалось открыть папку. {state.message}</p>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => {
              setState({ status: 'loading' });
              setAttempt((current) => current + 1);
            }}
          >
            Повторить
          </button>
        </div>
      )}
      {state.status === 'ready' && (
        <FolderContents
          manifest={state.manifest}
          transport={transport}
          busy={busy}
          onDownload={onDownload}
        />
      )}
    </section>
  );
}

function FolderContents({
  manifest,
  transport,
  busy,
  onDownload,
}: {
  readonly manifest: FolderManifest;
  readonly transport: BackupTransport;
  readonly busy: boolean;
  readonly onDownload: (file: FolderFile) => void;
}): JSX.Element {
  const folders = useMemo(() => folderContents(manifest), [manifest]);
  const loadThumbnail = useMemo(() => createThumbnailLoader(transport), [transport]);
  const navigation = useRef<HTMLElement>(null);
  const [path, setPath] = useState('');
  const [page, setPage] = useState(0);
  const [openFile, setOpenFile] = useState<FolderFile>();
  const [showSystemFiles, setShowSystemFiles] = useState(false);
  const listing = folders.get(path);
  const items = (showSystemFiles ? listing?.all : listing?.visible) ?? [];
  const systemFileCount = listing ? listing.all.length - listing.visible.length : 0;
  const pageCount = Math.ceil(items.length / PAGE_SIZE);
  const crumbs = [{ path: '', name: manifest.name }];
  if (path) {
    let current = '';
    for (const name of path.split('/')) {
      current = current ? `${current}/${name}` : name;
      crumbs.push({ path: current, name });
    }
  }

  function openDirectory(directory: string): void {
    setOpenFile(undefined);
    setPath(directory);
    setPage(0);
    navigation.current?.focus();
  }

  function changePage(next: number): void {
    setPage(next);
    navigation.current?.focus();
  }

  return (
    <>
      <nav ref={navigation} tabIndex={-1} className="folder-path" aria-label="Путь к папке">
        <ol>
          {crumbs.map((crumb, index) => (
            <li key={crumb.path}>
              {index > 0 && <ChevronRight size={14} aria-hidden="true" />}
              {crumb.path === path ? (
                <span aria-current="location">{crumb.name}</span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    openDirectory(crumb.path);
                  }}
                >
                  {crumb.name}
                </button>
              )}
            </li>
          ))}
        </ol>
      </nav>
      {openFile ? (
        <FolderPreview
          key={openFile.path}
          file={openFile}
          busy={busy}
          transport={transport}
          onBack={() => {
            setOpenFile(undefined);
            navigation.current?.focus();
          }}
          onDownload={onDownload}
        />
      ) : (
        <>
          {systemFileCount > 0 && (
            <label className="folder-system-files">
              <input
                type="checkbox"
                checked={showSystemFiles}
                onChange={(event) => {
                  setShowSystemFiles(event.currentTarget.checked);
                  setPage(0);
                }}
              />
              Показать служебные файлы ({systemFileCount})
            </label>
          )}
          {items.length === 0 ? (
            <div className="small-empty folder-browser-empty">
              <FolderClosed size={30} aria-hidden="true" />
              <p>Папка пуста</p>
            </div>
          ) : (
            <ul className="folder-grid" aria-label="Содержимое папки">
              {items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((item) => {
                if (item.kind === 'directory') {
                  const children = folders.get(item.path);
                  const count = (showSystemFiles ? children?.all : children?.visible)?.length ?? 0;
                  return (
                    <li key={item.path} className="folder-tile">
                      <button
                        type="button"
                        className="folder-tile-action"
                        aria-label={`Открыть папку ${item.name}`}
                        onClick={() => {
                          openDirectory(item.path);
                        }}
                      >
                        <span className="folder-thumbnail folder-thumbnail-directory">
                          <FolderClosed size={42} strokeWidth={1.45} aria-hidden="true" />
                        </span>
                        <span className="folder-tile-details">
                          <strong title={item.name}>{item.name}</strong>
                          <span className="muted">{count} внутри</span>
                        </span>
                      </button>
                    </li>
                  );
                }
                const { file, name } = item;
                const kind = folderPreviewFormat(name)?.kind;
                return (
                  <li key={item.path} className="folder-tile">
                    <button
                      type="button"
                      className="folder-tile-action"
                      aria-label={`${kind ? 'Открыть' : 'Скачать'} ${name}`}
                      disabled={!kind && busy}
                      onClick={() => {
                        if (kind) {
                          setOpenFile(file);
                        } else {
                          onDownload(file);
                        }
                      }}
                    >
                      <FolderThumbnail file={file} kind={kind} load={loadThumbnail} />
                      <span className="folder-tile-details">
                        <strong title={name}>{name}</strong>
                        <span className="muted">{formatBytes(file.backup.size)}</span>
                      </span>
                    </button>
                    {kind && (
                      <button
                        type="button"
                        className="icon-button folder-tile-download"
                        aria-label={`Скачать ${name}`}
                        title="Скачать файл"
                        disabled={busy}
                        onClick={() => {
                          onDownload(file);
                        }}
                      >
                        <Download size={17} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {pageCount > 1 && (
            <nav className="folder-pagination" aria-label="Страницы папки">
              <button
                type="button"
                className="icon-button"
                aria-label="Предыдущая страница"
                disabled={page === 0}
                onClick={() => {
                  changePage(page - 1);
                }}
              >
                <ChevronLeft size={18} aria-hidden="true" />
              </button>
              <span aria-live="polite">
                {page + 1} из {pageCount}
              </span>
              <button
                type="button"
                className="icon-button"
                aria-label="Следующая страница"
                disabled={page + 1 === pageCount}
                onClick={() => {
                  changePage(page + 1);
                }}
              >
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </nav>
          )}
        </>
      )}
    </>
  );
}
