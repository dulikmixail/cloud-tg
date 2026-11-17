'use client';
import { ArrowRight, FolderClosed, Layers3, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import type { JSX } from 'react';
import { useState } from 'react';

import { About } from '@/components/about';
import type { Section } from '@/components/app-shell';
import { Shell } from '@/components/app-shell';
import { BrowserReadiness } from '@/components/browser-readiness';
import { Hero } from '@/components/hero';
import type { BrowserCapabilities } from '@/infrastructure/browser-capabilities';

export function Welcome({
  onConnect,
  onDemo,
  error,
  busy = false,
  capabilities,
}: {
  readonly onConnect: () => void;
  readonly onDemo: () => void;
  readonly error?: string;
  readonly busy?: boolean;
  readonly capabilities: BrowserCapabilities | undefined;
}): JSX.Element {
  const [section, setSection] = useState<Section>('files');
  return (
    <Shell section={section} onNavigate={setSection} onConnect={onConnect} busy={busy}>
      {section === 'about' ? (
        <About />
      ) : (
        <>
          <div className="page-heading">
            <div>
              <span className="eyebrow">ВАШЕ ЛИЧНОЕ ОБЛАКО</span>
              <h1>
                {section === 'transfers' ? 'Передачи' : 'Мой диск'}
                <span className="heading-dot">.</span>
              </h1>
              <p>Всё важное — в одном месте.</p>
            </div>
            <span className="outline-badge">
              <Sparkles size={14} aria-hidden="true" />
              Меньше лишнего. Больше своего.
            </span>
          </div>
          {error && (
            <div className="message message-error" role="alert">
              {error}
            </div>
          )}
          {busy && (
            <p className="message" role="status">
              Открываем пространство…
            </p>
          )}
          <BrowserReadiness capabilities={capabilities} />
          <Hero onConnect={onConnect} onDemo={onDemo} busy={busy} />
          <div className="feature-strip">
            <article>
              <span className="feature-icon">
                <Layers3 size={20} aria-hidden="true" />
              </span>
              <div>
                <h3>Без ручного разделения</h3>
                <p>Большой файл? Разобьём на части.</p>
              </div>
            </article>
            <article>
              <span className="feature-icon">
                <RefreshCw size={19} aria-hidden="true" />
              </span>
              <div>
                <h3>Можно продолжить</h3>
                <p>Сохраняем прогресс загрузки.</p>
              </div>
            </article>
            <article>
              <span className="feature-icon">
                <ShieldCheck size={21} aria-hidden="true" />
              </span>
              <div>
                <h3>Проверяем целостность</h3>
                <p>Контрольная сумма каждой части.</p>
              </div>
            </article>
          </div>
          <section className="welcome-files">
            <div className="section-heading">
              <h2>Ваши файлы</h2>
              <span className="muted">Пока пусто</span>
            </div>
            <div className="welcome-empty">
              <span className="empty-folder">
                <FolderClosed size={39} strokeWidth={1.4} aria-hidden="true" />
              </span>
              <h3>Место для вашей первой копии</h3>
              <p>
                Подключите Telegram или посмотрите,
                <br />
                как всё устроено, в деморежиме.
              </p>
              <button type="button" className="text-button" onClick={onDemo} disabled={busy}>
                Открыть демо
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>
          </section>
        </>
      )}
    </Shell>
  );
}
