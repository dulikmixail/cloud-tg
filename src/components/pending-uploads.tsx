import { CheckCheck, X } from 'lucide-react';
import type { JSX } from 'react';

import type { Checkpoint } from '@/domain/ports';

import { FileIcon } from './file-table';
import { formatBytes } from './format';

export function PendingUploads({
  pending,
  onChoose,
  onForget,
  busy,
}: {
  readonly pending: readonly Checkpoint[];
  readonly onChoose: () => void;
  readonly onForget: (id: string) => void;
  readonly busy: boolean;
}): JSX.Element {
  return (
    <section className="pending-section">
      <div className="section-heading">
        <h2>Незавершённые загрузки</h2>
        <span className="muted">{pending.length}</span>
      </div>
      {pending.length === 0 ? (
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
              disabled={busy}
              onClick={onChoose}
            >
              Выбрать исходный файл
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
      {pending.length > 0 && (
        <p className="pending-hint">
          Выберите тот же файл. Уже отправленные части будут проверены и использованы повторно.
          Прогресс хранится в этом браузере.
        </p>
      )}
    </section>
  );
}
