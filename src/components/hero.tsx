import { ArrowRight, Check, CheckCheck, Cloud, FileStack, Send } from 'lucide-react';
import type { JSX } from 'react';

function CloudIllustration(): JSX.Element {
  return (
    <div className="cloud-illustration" aria-hidden="true">
      <div className="orbit orbit-one" />
      <div className="orbit orbit-two" />
      <div className="floating-file floating-file-back">
        <FileStack size={31} />
      </div>
      <div className="floating-file floating-file-front">
        <span className="paper-line" />
        <span className="paper-line short" />
        <FileStack size={32} />
      </div>
      <div className="illustration-cloud">
        <Cloud size={115} strokeWidth={1.3} />
      </div>
      <span className="illustration-check">
        <Check size={22} strokeWidth={3} />
      </span>
      <span className="illustration-spark spark-one">+</span>
      <span className="illustration-spark spark-two">+</span>
    </div>
  );
}

export function Hero({
  onConnect,
  onDemo,
  connected = false,
  busy = false,
}: {
  readonly onConnect: () => void;
  readonly onDemo?: () => void;
  readonly connected?: boolean;
  readonly busy?: boolean;
}): JSX.Element {
  return (
    <section className={connected ? 'hero hero-compact' : 'hero'}>
      <div className="hero-copy">
        <span className="hero-label">
          <span className="mini-telegram">
            <Send size={12} aria-hidden="true" />
          </span>
          ПРИВЫЧНЫЙ TELEGRAM. НОВЫЕ ВОЗМОЖНОСТИ.
        </span>
        <h2>
          Ваши файлы.
          <br />В вашем <span>Telegram.</span>
        </h2>
        <p>
          {connected
            ? 'Сохраняйте важное, а Cloud TG позаботится о частях и проверке целостности.'
            : 'Превратите «Избранное» в удобный диск для резервных копий. Даже если файл больше 2 ГБ.'}
        </p>
        {!connected && (
          <div className="hero-actions">
            <button
              type="button"
              className="button button-primary"
              onClick={onConnect}
              disabled={busy}
            >
              <Send size={16} aria-hidden="true" />
              Подключить Telegram
              <ArrowRight size={16} aria-hidden="true" />
            </button>
            <button type="button" className="button button-quiet" onClick={onDemo} disabled={busy}>
              Попробовать демо
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="hero-footnote">
          <CheckCheck size={15} aria-hidden="true" />
          {connected
            ? 'Копии хранятся в вашем «Избранном»'
            : 'Без подписки на Cloud TG · В вашем аккаунте'}
        </div>
      </div>
      <CloudIllustration />
    </section>
  );
}
