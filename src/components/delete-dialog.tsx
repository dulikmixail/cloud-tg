'use client';

import { Trash2 } from 'lucide-react';
import type { JSX } from 'react';
import { useEffect, useRef } from 'react';

import type { CatalogEntry } from '@/domain/manifest';

export function DeleteDialog({
  entries,
  onCancel,
  onConfirm,
}: {
  readonly entries: readonly CatalogEntry[];
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="auth-dialog delete-dialog"
      aria-labelledby="delete-title"
      aria-describedby="delete-description"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <span className="auth-icon delete-icon">
        <Trash2 size={27} aria-hidden="true" />
      </span>
      <h2 id="delete-title">
        {entries.length === 1 ? 'Удалить копию?' : 'Удалить выбранные копии?'}
      </h2>
      <p id="delete-description">
        {entries.length === 1
          ? `«${entries[0]?.name ?? ''}» и все её части будут удалены из хранилища.`
          : `Выбрано файлов: ${String(entries.length)}. Они и все их части будут удалены из хранилища.`}{' '}
        {entries.length === 1
          ? 'Восстановить файл после этого не получится.'
          : 'Восстановить файлы после этого не получится.'}
      </p>
      {entries.length > 1 && (
        <ul className="delete-file-list" aria-label="Файлы для удаления">
          {entries.map((entry) => (
            <li key={entry.id}>{entry.name}</li>
          ))}
        </ul>
      )}
      <div className="delete-dialog-actions">
        <button type="button" className="button button-secondary" onClick={onCancel} autoFocus>
          Отмена
        </button>
        <button type="button" className="button button-danger" onClick={onConfirm}>
          {entries.length === 1 ? 'Удалить копию' : 'Удалить выбранные файлы'}
        </button>
      </div>
    </dialog>
  );
}
