import { FolderClosed, FolderOpen, RefreshCw, Trash2 } from 'lucide-react';
import type { JSX } from 'react';

import { formatDate } from '@/components/format';
import type { FolderCatalogEntry } from '@/domain/folder-manifest';
import type { FolderRestoreProgress } from '@/domain/folder-restore';

import type { FolderCatalog, FolderRestoreReport } from './drive-state';
import { FolderTransferStatus } from './folder-backup-panel';

export function FolderRestorePanel({
  catalog,
  report,
  supported,
  busy,
  onRefresh,
  onBrowse,
  onRestore,
  onDelete,
}: {
  readonly catalog: FolderCatalog;
  readonly report: FolderRestoreReport | undefined;
  readonly supported: boolean | undefined;
  readonly busy: boolean;
  readonly onRefresh: () => void;
  readonly onBrowse: (entry: FolderCatalogEntry) => void;
  readonly onRestore: (entry: FolderCatalogEntry) => void;
  readonly onDelete: (entry: FolderCatalogEntry) => void;
}): JSX.Element {
  const { entries } = catalog;
  return (
    <section className="folder-backup" aria-labelledby="folder-restore-title">
      <div className="folder-backup-header">
        <div className="section-heading">
          <FolderClosed size={19} aria-hidden="true" />
          <h2 id="folder-restore-title" tabIndex={-1}>
            Мои бэкапы
          </h2>
        </div>
        <button
          type="button"
          className="icon-button"
          title="Обновить список бэкапов папок"
          aria-label="Обновить список бэкапов папок"
          disabled={busy || catalog.loading}
          onClick={onRefresh}
        >
          <RefreshCw
            size={17}
            className={catalog.loading ? 'spinning' : undefined}
            aria-hidden="true"
          />
        </button>
      </div>
      {catalog.error && (
        <p className="muted" role="alert">
          Не удалось обновить список папок. {catalog.error}
        </p>
      )}
      {catalog.loading && (
        <p className="muted" role="status">
          Загружаем список бэкапов папок…
        </p>
      )}
      {entries.length === 0 && !catalog.loading && !catalog.error && (
        <p className="muted">Копии папок появятся здесь.</p>
      )}
      {entries.length > 0 && (
        <>
          {supported === false && (
            <p className="muted">
              Для восстановления папки откройте Cloud TG в Chrome или Edge на компьютере.
            </p>
          )}
          <ul className="folder-restore-list">
            {entries.map((entry) => (
              <li key={entry.id} className="folder-restore-row">
                <div className="folder-restore-name">
                  <strong title={entry.name}>{entry.name}</strong>
                  <span className="muted">
                    {formatDate(entry.createdAt)} ·{' '}
                    {entry.fileCount === null
                      ? 'Незавершённая копия'
                      : `${String(entry.fileCount)} файлов`}{' '}
                    · {entry.id.slice(0, 8)}
                  </span>
                </div>
                <div className="folder-backup-actions">
                  {entry.fileCount !== null && (
                    <>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        aria-label={`Открыть папку ${entry.name} · ${entry.id.slice(0, 8)}`}
                        disabled={busy || catalog.loading}
                        onClick={() => {
                          onBrowse(entry);
                        }}
                      >
                        <FolderOpen size={16} aria-hidden="true" />
                        Открыть папку
                      </button>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        aria-label={`Восстановить папку ${entry.name} · ${entry.id.slice(0, 8)}`}
                        disabled={busy || catalog.loading || supported !== true}
                        onClick={() => {
                          onRestore(entry);
                        }}
                      >
                        Восстановить папку
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="icon-button delete-action"
                    aria-label={`Удалить бэкап папки ${entry.name} · ${entry.id.slice(0, 8)}`}
                    title="Удалить бэкап папки со всеми версиями"
                    disabled={busy || catalog.loading}
                    onClick={() => {
                      onDelete(entry);
                    }}
                  >
                    <Trash2 size={17} aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {report && <FolderRestoreReportView report={report} />}
    </section>
  );
}

function FolderRestoreReportView({
  report,
}: {
  readonly report: FolderRestoreReport;
}): JSX.Element {
  const { restored, unchanged, issues } = report.summary;
  const conflicts = issues.filter((issue) => issue.kind === 'conflict').length;
  const title =
    report.status === 'stopped'
      ? 'Восстановление остановлено'
      : issues.length > 0
        ? 'Восстановление завершено с замечаниями'
        : 'Восстановление завершено';
  return (
    <div className="folder-restore-report">
      <div role="status">
        <strong>{title}</strong>
        <p>
          Копия «{report.name}» в папку «{report.destination}»
        </p>
        <p>
          Записано {restored} · Уже на диске {unchanged} · Конфликтов {conflicts} · Ошибок{' '}
          {issues.length - conflicts}
        </p>
      </div>
      {issues.length > 0 && (
        <details>
          <summary>Показать конфликты и ошибки</summary>
          <ul>
            {issues.map((issue) => (
              <li key={issue.path}>
                <strong>{issue.path}</strong>
                <span>{issue.message}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function FolderRestoreStatus({
  progress,
  onPause,
}: {
  readonly progress: FolderRestoreProgress | 'loading';
  readonly onPause: () => void;
}): JSX.Element {
  const title =
    progress === 'loading'
      ? 'Получаем описание папки из копии'
      : progress.stage === 'directories'
        ? 'Создаём подпапки'
        : 'Восстанавливаем файлы';
  return (
    <FolderTransferStatus
      label="Восстановление папки"
      title={title}
      path={progress === 'loading' ? undefined : progress.path}
      pauseLabel="Приостановить восстановление папки"
      onPause={onPause}
    >
      {progress !== 'loading' && (
        <div className="transfer-meta">
          <span>
            {progress.stage === 'directories' ? 'Подпапка' : 'Файл'} {progress.completed + 1} из{' '}
            {progress.total}
          </span>
        </div>
      )}
    </FolderTransferStatus>
  );
}
