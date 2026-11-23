'use client';

import { Trash2 } from 'lucide-react';
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { StorageDeletionPlan } from '@/application/storage-deletion';

const CLEAR_PHRASE = 'ОЧИСТИТЬ ДИСК';

export function StorageDeleteDialog({
  plan,
  demo,
  onCancel,
  onConfirm,
}: {
  readonly plan: StorageDeletionPlan;
  readonly demo: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [finalStep, setFinalStep] = useState(false);
  const [phrase, setPhrase] = useState('');
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const clearDrive = plan.scope.kind === 'drive';
  const canConfirm = !clearDrive || (acknowledged && finalStep && phrase === CLEAR_PHRASE);
  const { counts } = plan;
  return (
    <dialog
      ref={dialog}
      className="auth-dialog delete-dialog"
      aria-labelledby="storage-delete-title"
      aria-describedby="storage-delete-description"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <span className="auth-icon delete-icon">
        <Trash2 size={27} aria-hidden="true" />
      </span>
      <h2 id="storage-delete-title">
        {clearDrive
          ? finalStep
            ? 'Подтвердите полную очистку'
            : 'Очистить диск Cloud TG?'
          : 'Удалить бэкап папки?'}
      </h2>
      <p id="storage-delete-description">
        {plan.scope.kind === 'folder'
          ? `Все версии папки «${plan.scope.name}» (${plan.scope.id.slice(0, 8)}) будут удалены.`
          : 'Все бэкапы файлов и папок Cloud TG будут удалены вместе с частями прерванных загрузок.'}{' '}
        {demo
          ? 'Копии находятся в деморежиме.'
          : 'Документы Cloud TG удаляются из «Избранного». Личные файлы и сообщения сохранятся.'}{' '}
        Удаление необратимо. Исходные файлы на компьютере сохранятся.
      </p>
      <ul className="delete-file-list" aria-label="Что будет удалено">
        <li>Описаний папок — {counts.folders}</li>
        <li>Описаний файлов — {counts.files}</li>
        <li>Частей файлов — {counts.parts}</li>
        <li>Записей прогресса в этом браузере — {plan.checkpointCount}</li>
      </ul>
      {plan.checkpointsUnavailable && (
        <p role="status">Записи прогресса сейчас недоступны в браузере.</p>
      )}
      {clearDrive &&
        (finalStep ? (
          <label className="form-label" key="phrase">
            <span>
              Введите <strong>{CLEAR_PHRASE}</strong>
            </span>
            <input
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={phrase}
              onChange={(event) => {
                setPhrase(event.currentTarget.value);
              }}
            />
          </label>
        ) : (
          <label className="delete-acknowledgement">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => {
                setAcknowledged(event.currentTarget.checked);
              }}
            />
            <span>Я понимаю, что резервные копии будут удалены без возможности восстановления</span>
          </label>
        ))}
      <div className="delete-dialog-actions">
        <button
          type="button"
          className="button button-secondary"
          onClick={onCancel}
          autoFocus={!finalStep}
        >
          Отмена
        </button>
        {clearDrive && !finalStep ? (
          <button
            type="button"
            className="button button-secondary"
            disabled={!acknowledged}
            onClick={() => {
              setFinalStep(true);
            }}
          >
            Продолжить
          </button>
        ) : (
          <button
            type="button"
            className="button button-danger"
            disabled={!canConfirm}
            onClick={() => {
              if (canConfirm) {
                onConfirm();
              }
            }}
          >
            {clearDrive ? 'Очистить диск' : 'Удалить бэкап папки'}
          </button>
        )}
      </div>
    </dialog>
  );
}
