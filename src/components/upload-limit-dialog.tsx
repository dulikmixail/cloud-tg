'use client';

import { CircleAlert } from 'lucide-react';
import type { JSX } from 'react';
import { useEffect, useRef } from 'react';

import { formatBytes } from './format';

export function UploadLimitDialog({
  files,
  onCancel,
  onContinue,
}: {
  readonly files: readonly File[];
  readonly onCancel: () => void;
  readonly onContinue: () => void;
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="auth-dialog delete-dialog"
      aria-labelledby="upload-limit-title"
      aria-describedby="upload-limit-description"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <span className="auth-icon">
        <CircleAlert size={27} aria-hidden="true" />
      </span>
      <h2 id="upload-limit-title">Восстановление здесь ограничено</h2>
      <p id="upload-limit-description">
        Этот браузер сохраняет файл через память, максимум 128 МиБ. Большие копии можно отправить в
        Telegram, но восстановить их здесь не получится. Для этого понадобится браузер с потоковым
        сохранением.
      </p>
      <ul className="delete-file-list" aria-label="Файлы больше 128 МиБ">
        {files.map((file, index) => (
          <li
            key={`${file.name}-${String(index)}`}
          >{`${file.name} · ${formatBytes(file.size)}`}</li>
        ))}
      </ul>
      <div className="delete-dialog-actions">
        <button type="button" className="button button-secondary" onClick={onCancel} autoFocus>
          Отмена
        </button>
        <button type="button" className="button button-primary" onClick={onContinue}>
          Всё равно загрузить
        </button>
      </div>
    </dialog>
  );
}
