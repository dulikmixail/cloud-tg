import { FolderClosed, Pause } from 'lucide-react';
import type { JSX, ReactNode } from 'react';

import { formatBytes, formatDate } from '@/components/format';
import type { FolderBackupProgress } from '@/domain/folder-backup';

import type { FolderSelection } from './use-drive';
import { NEW_FOLDER } from './use-drive';

interface FolderBackupPanelProps {
  readonly selection: FolderSelection | undefined;
  readonly supported: boolean;
  readonly busy: boolean;
  readonly demo: boolean;
  readonly onChoose: () => void;
  readonly onSelect: (id: string) => void;
  readonly onSave: () => void;
}

export function FolderBackupPanel({
  selection,
  supported,
  busy,
  demo,
  onChoose,
  onSelect,
  onSave,
}: FolderBackupPanelProps): JSX.Element {
  const destination = selection?.targets.find((target) => target.id === selection.targetId);
  return (
    <section className="folder-backup" aria-labelledby="folder-backup-title">
      <div className="folder-backup-header">
        <div className="section-heading">
          <FolderClosed size={19} aria-hidden="true" />
          <h2 id="folder-backup-title">Резервная копия папки</h2>
        </div>
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={onChoose}
          disabled={busy || !supported}
        >
          Выбрать папку
        </button>
      </div>
      {!supported && <p className="muted">Выбор папки доступен в Chrome и Edge на компьютере.</p>}
      {selection && (
        <div className="folder-backup-form">
          <p className="folder-backup-source">
            <span className="muted">Папка на диске</span>
            <strong title={selection.directory.name}>{selection.directory.name}</strong>
          </p>
          {selection.targets.length > 0 && (
            <label className="folder-backup-destination">
              <span className="muted">{demo ? 'Копия в деморежиме' : 'Копия в Telegram'}</span>
              <select
                value={selection.targetId}
                onChange={(event) => {
                  onSelect(event.currentTarget.value);
                }}
                disabled={busy}
              >
                <option value="" disabled>
                  Выберите копию
                </option>
                <option value={NEW_FOLDER}>Новая резервная копия</option>
                {selection.targets.map(({ id, name, latest }) => (
                  <option key={id} value={id}>
                    {name} · {id.slice(0, 8)} ·{' '}
                    {latest && latest.fileCount !== null
                      ? `${formatDate(latest.createdAt)}, файлов: ${String(latest.fileCount)}`
                      : 'первый бэкап не завершён'}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            className="button button-primary button-small"
            onClick={onSave}
            disabled={busy || !selection.targetId}
          >
            {destination?.latest && destination.latest.fileCount !== null
              ? 'Обновить копию'
              : 'Сохранить папку'}
          </button>
        </div>
      )}
    </section>
  );
}

export function FolderBackupStatus({
  progress,
  onPause,
}: {
  readonly progress: FolderBackupProgress;
  readonly onPause: () => void;
}): JSX.Element {
  const labels: Record<FolderBackupProgress['stage'], string> = {
    scanning: 'Читаем список файлов и подпапок',
    hashing: 'Проверяем содержимое файла',
    saving: 'Проверяем копии и сохраняем файлы',
    committing: 'Сохраняем структуру папки',
  };
  const { fileProgress } = progress;
  return (
    <FolderTransferStatus
      label="Копирование папки"
      title={labels[progress.stage]}
      path={progress.path}
      pauseLabel="Приостановить бэкап папки"
      onPause={onPause}
    >
      {fileProgress && (
        <>
          <progress
            max={fileProgress.totalBytes || 1}
            value={fileProgress.totalBytes === 0 ? 1 : fileProgress.completedBytes}
            aria-label={labels.hashing}
          />
          <div className="transfer-meta">
            <span>
              {formatBytes(fileProgress.completedBytes)} из {formatBytes(fileProgress.totalBytes)}
            </span>
          </div>
        </>
      )}
      {progress.total !== undefined && (
        <div className="transfer-meta">
          <span>
            Обработано {progress.uploaded + progress.reused} из {progress.total}
          </span>
          <span>
            Загружено {progress.uploaded} · Уже было {progress.reused}
          </span>
        </div>
      )}
    </FolderTransferStatus>
  );
}

export function FolderTransferStatus({
  label,
  title,
  path,
  pauseLabel,
  onPause,
  children,
}: {
  readonly label: string;
  readonly title: string;
  readonly path: string | undefined;
  readonly pauseLabel: string;
  readonly onPause: () => void;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <section className="transfer-card" aria-label={label}>
      <div className="transfer-icon">
        <FolderClosed aria-hidden="true" />
      </div>
      <div className="transfer-details">
        <div className="transfer-title">
          <strong>{title}</strong>
        </div>
        {path && (
          <p className="folder-progress-path" title={path}>
            {path}
          </p>
        )}
        {children}
      </div>
      <button type="button" className="icon-button" onClick={onPause} aria-label={pauseLabel}>
        <Pause size={18} aria-hidden="true" />
      </button>
    </section>
  );
}
