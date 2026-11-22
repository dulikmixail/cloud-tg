import { CheckCheck, X } from 'lucide-react';
import type { JSX } from 'react';

import type { Checkpoint, CheckpointInspection } from '@/domain/ports';

import { FileIcon } from './file-table';
import { formatBytes } from './format';

export function PendingUploads({
  pending,
  corrupt,
  onChoose,
  onChooseFolder,
  canChooseFolder,
  onForget,
  busy,
}: {
  readonly pending: readonly Checkpoint[];
  readonly corrupt: CheckpointInspection['corrupt'];
  readonly onChoose: () => void;
  readonly onChooseFolder: () => void;
  readonly canChooseFolder: boolean;
  readonly onForget: (id: string) => void;
  readonly busy: boolean;
}): JSX.Element {
  return (
    <section className="pending-section">
      <div className="section-heading">
        <h2>Незавершённые загрузки</h2>
        <span className="muted">{pending.length + corrupt.length}</span>
      </div>
      {pending.length === 0 && corrupt.length === 0 ? (
        <div className="small-empty">
          <CheckCheck size={30} aria-hidden="true" />
          <h3>Всё на своих местах</h3>
          <p>Здесь появятся загрузки, которые можно продолжить после перерыва.</p>
        </div>
      ) : (
        pending.map((item) => (
          <article key={item.id} className="pending-row">
            <FileIcon name={item.name} />
            <div className="pending-info">
              <strong>{item.name}</strong>
              <span>
                {formatBytes(item.size)} · сохранено частей: {item.parts.length}
              </span>
            </div>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={busy || (Boolean(item.folder) && !canChooseFolder)}
              onClick={item.folder ? onChooseFolder : onChoose}
            >
              {item.folder ? 'Выбрать папку' : 'Выбрать исходный файл'}
            </button>
            <button
              type="button"
              className="icon-button"
              title="Забыть локальный прогресс. Отправленные части останутся в Telegram."
              aria-label={`Забыть прогресс ${item.name}`}
              disabled={busy}
              onClick={() => {
                onForget(item.id);
              }}
            >
              <X size={17} />
            </button>
          </article>
        ))
      )}
      {corrupt.map((item) => (
        <article key={item.id} className="pending-row">
          <div className="pending-info">
            <strong>Повреждённая запись прогресса</strong>
            <span>ID: {item.id}. Продолжить эту загрузку нельзя.</span>
          </div>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={busy}
            onClick={() => {
              onForget(item.id);
            }}
          >
            Удалить запись
          </button>
        </article>
      ))}
      {pending.length > 0 && (
        <p className="pending-hint">
          Выберите тот же файл или папку. Уже отправленные части будут проверены и использованы
          повторно. Прогресс хранится в этом браузере.
        </p>
      )}
    </section>
  );
}
