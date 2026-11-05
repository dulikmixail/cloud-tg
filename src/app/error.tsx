'use client';

import type { JSX } from 'react';

export default function ErrorPage({
  reset,
}: {
  readonly error: Error;
  readonly reset: () => void;
}): JSX.Element {
  return (
    <main className="fatal-error">
      <h1>Не удалось открыть диск</h1>
      <p>Попробуйте перезагрузить интерфейс. Завершённые копии остаются в Telegram.</p>
      <button type="button" className="button button-primary" onClick={reset}>
        Попробовать снова
      </button>
    </main>
  );
}
