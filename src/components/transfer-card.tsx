import { Check, CloudUpload, Download, Pause, ScanLine } from 'lucide-react';
import type { JSX } from 'react';

import type { TransferProgress } from '@/domain/ports';

import { formatBytes } from './format';

interface TransferCardProps {
  readonly progress: TransferProgress;
  readonly bytesPerSecond: number | undefined;
  readonly onPause?: (() => void) | undefined;
}

export function TransferCard({
  progress,
  bytesPerSecond,
  onPause,
}: TransferCardProps): JSX.Element {
  const percent =
    progress.totalBytes === 0
      ? 100
      : Math.min(100, Math.round((progress.completedBytes / progress.totalBytes) * 100));
  const labels: Record<TransferProgress['stage'], string> = {
    hashing: 'Проверяем исходный файл',
    uploading: 'Сохраняем в облако',
    committing: 'Сохраняем описание копии',
    downloading: 'Восстанавливаем и проверяем',
  };
  const Icon =
    progress.stage === 'downloading'
      ? Download
      : progress.stage === 'hashing'
        ? ScanLine
        : progress.stage === 'committing'
          ? Check
          : CloudUpload;
  return (
    <section className="transfer-card" aria-label="Текущая передача">
      <div className="transfer-icon">
        <Icon aria-hidden="true" />
      </div>
      <div className="transfer-details">
        <div className="transfer-title">
          <strong>{progress.name}</strong>
          <span>{percent}%</span>
        </div>
        <progress max={100} value={percent} aria-label={labels[progress.stage]} />
        <div className="transfer-meta">
          <span>
            {labels[progress.stage]} · часть {progress.part} из {progress.partCount}
          </span>
          <span>
            {(progress.stage === 'uploading' || progress.stage === 'downloading') && (
              <>
                <span aria-label="Скорость передачи">
                  Скорость:{' '}
                  {bytesPerSecond === undefined
                    ? '—'
                    : `${formatBytes(Math.round(bytesPerSecond))}/с`}
                </span>
                {' · '}
              </>
            )}
            {formatBytes(progress.completedBytes)} / {formatBytes(progress.totalBytes)}
          </span>
        </div>
      </div>
      {onPause && (
        <button
          type="button"
          className="icon-button"
          onClick={onPause}
          aria-label="Приостановить передачу"
        >
          <Pause size={18} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
