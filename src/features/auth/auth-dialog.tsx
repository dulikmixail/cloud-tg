'use client';

import {
  ArrowRight,
  ExternalLink,
  KeyRound,
  LoaderCircle,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import Image from 'next/image';
import { encodeQR } from 'qr';
import type { JSX, SubmitEvent } from 'react';
import { useState } from 'react';

import { useModalDialog } from '@/components/use-modal-dialog';
import { credentialsSchema } from '@/infrastructure/credentials';

import type { SessionController } from './use-session';

export function AuthDialog({ auth }: { readonly auth: SessionController }): JSX.Element {
  const dialog = useModalDialog(auth.closeAuth);
  const [validation, setValidation] = useState<string | undefined>(undefined);
  const { step, qrCode, busy, error } = auth.state;
  const formError = validation ?? error;

  const titles = {
    api: 'Подключим ваш Telegram',
    qr: 'Вход по QR-коду',
    phone: 'Ваш номер телефона',
    code: 'Проверьте Telegram',
    password: 'Ещё один шаг',
  };
  const descriptions = {
    api: 'Один раз укажите данные приложения Telegram. Они останутся в этом браузере.',
    qr: 'Откройте Telegram на телефоне. В меню «Настройки → Устройства → Подключить устройство» отсканируйте QR-код.',
    phone: 'Войдите в аккаунт, в «Избранном» которого будут храниться резервные копии.',
    code: 'Введите код входа, отправленный Telegram. Он может прийти в приложение или другим способом, выбранным Telegram.',
    password: 'Введите пароль двухэтапной аутентификации Telegram. Мы не сохраняем его.',
  };

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    setValidation(undefined);
    const form = new FormData(event.currentTarget);
    if (step === 'api') {
      const result = credentialsSchema.safeParse({
        apiId: Number(form.get('apiId')),
        apiHash: form.get('apiHash'),
      });
      if (!result.success) {
        setValidation(
          'API ID должен быть положительным числом, API Hash — 32 шестнадцатеричных символа.',
        );
        return;
      }
      auth.connect(result.data);
    } else {
      const value = form.get('value');
      if (typeof value !== 'string' || value.length === 0) {
        return;
      }
      if (step === 'phone') {
        auth.sendCode(value);
      } else if (step === 'code') {
        auth.signIn(value);
        event.currentTarget.reset();
      } else if (step === 'password') {
        auth.checkPassword(value);
        event.currentTarget.reset();
      }
    }
  }

  return (
    <dialog
      {...dialog}
      className="auth-dialog"
      aria-labelledby="auth-title"
      aria-describedby="auth-description"
    >
      <button
        type="button"
        className="icon-button dialog-close"
        aria-label="Закрыть подключение"
        onClick={auth.closeAuth}
      >
        <X size={20} aria-hidden="true" />
      </button>
      <span className="auth-icon">
        <Send size={30} aria-hidden="true" />
      </span>
      <h2 id="auth-title">{titles[step]}</h2>
      <p id="auth-description">{descriptions[step]}</p>
      {step === 'qr' ? (
        <div className="auth-qr">
          {qrCode && qrCode !== 'scanned' ? (
            <Image
              src={encodeQR(qrCode.url, 'data-url', { scale: 8 })}
              width={208}
              height={208}
              alt="QR-код для входа в Telegram"
              unoptimized
            />
          ) : busy ? (
            <p className="auth-qr-status" role="status">
              <LoaderCircle size={17} className="spinning" aria-hidden="true" />
              {qrCode === 'scanned' ? 'Подтверждаем вход…' : 'Готовим QR-код…'}
            </p>
          ) : null}
          {error && (
            <>
              <p className="form-error" role="alert">
                {error}
              </p>
              <button
                type="button"
                className="button button-primary auth-submit"
                onClick={() => {
                  auth.switchAuthMethod('qr');
                }}
                disabled={busy}
              >
                Повторить
              </button>
            </>
          )}
        </div>
      ) : (
        <form key={step} onSubmit={submit}>
          {step === 'api' ? (
            <>
              <label className="form-label">
                API ID
                <input
                  name="apiId"
                  inputMode="numeric"
                  pattern="[0-9]+"
                  placeholder="Например, 12345678"
                  required
                  autoComplete="off"
                  disabled={busy}
                />
              </label>
              <label className="form-label">
                API Hash
                <input
                  name="apiHash"
                  type="password"
                  minLength={32}
                  maxLength={32}
                  placeholder="32 символа из Telegram"
                  required
                  autoComplete="off"
                  disabled={busy}
                />
              </label>
              <a
                className="api-help"
                href="https://my.telegram.org/apps"
                target="_blank"
                rel="noreferrer"
              >
                Получить API ID и API Hash
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            </>
          ) : (
            <label className="form-label">
              {step === 'phone' ? 'Номер телефона' : step === 'code' ? 'Код входа' : 'Пароль 2FA'}
              <input
                name="value"
                type={step === 'password' ? 'password' : 'text'}
                inputMode={step === 'password' ? 'text' : step === 'phone' ? 'tel' : 'numeric'}
                autoComplete={
                  step === 'password'
                    ? 'current-password'
                    : step === 'phone'
                      ? 'tel'
                      : 'one-time-code'
                }
                {...(step === 'phone'
                  ? { pattern: '[+][1-9][0-9]{7,14}', placeholder: '+375291234567' }
                  : step === 'code'
                    ? { pattern: '[0-9]{4,8}', placeholder: 'Код из Telegram', maxLength: 8 }
                    : { placeholder: 'Пароль Telegram' })}
                required
                disabled={busy}
              />
            </label>
          )}
          {formError && (
            <p className="form-error" role="alert">
              {formError}
            </p>
          )}
          <button type="submit" className="button button-primary auth-submit" disabled={busy}>
            {busy ? (
              <>
                <LoaderCircle size={17} className="spinning" aria-hidden="true" />
                Подключаемся…
              </>
            ) : (
              <>
                {step === 'phone'
                  ? 'Получить код'
                  : step === 'password'
                    ? 'Войти в Telegram'
                    : 'Продолжить'}
                <ArrowRight size={17} aria-hidden="true" />
              </>
            )}
          </button>
        </form>
      )}
      {(step === 'qr' || step === 'phone') && (
        <div className="auth-alternatives">
          <button
            type="button"
            className="button button-secondary"
            onClick={() => {
              auth.switchAuthMethod(step === 'qr' ? 'phone' : 'qr');
            }}
            disabled={step === 'phone' && busy}
          >
            {step === 'qr' ? 'Войти по номеру' : 'Войти по QR-коду'}
          </button>
          <button type="button" className="button button-secondary" onClick={auth.editCredentials}>
            Изменить API ID и Hash
          </button>
        </div>
      )}
      <div className="auth-security">
        <KeyRound size={16} aria-hidden="true" />
        <p>
          Сессия даёт доступ к аккаунту и хранится в IndexedDB. Входите на доверенном устройстве.
          Коды и пароль не сохраняются.
        </p>
      </div>
      <div className="auth-bottom">
        <ShieldCheck size={14} aria-hidden="true" />
        Файлы отправляются напрямую в Telegram
      </div>
    </dialog>
  );
}
