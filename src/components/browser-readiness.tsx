import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react';
import type { JSX } from 'react';

import type { BrowserCapabilities } from '@/infrastructure/browser-capabilities';

export function BrowserReadiness({
  capabilities,
}: {
  readonly capabilities: BrowserCapabilities | undefined;
}): JSX.Element {
  const checks = [
    ['HTTPS или localhost', capabilities?.secureContext],
    ['Web Crypto', capabilities?.webCrypto],
    ['Web Locks', capabilities?.webLocks],
    ['IndexedDB: чтение и запись', capabilities?.indexedDB],
  ] as const;
  return (
    <section className="browser-readiness" aria-label="Возможности браузера">
      <h2>Проверка браузера перед передачей</h2>
      <ul>
        {checks.map(([label, available]) => (
          <li key={label} className={available === false ? 'capability-failed' : undefined}>
            {available === undefined ? (
              <LoaderCircle size={15} aria-hidden="true" />
            ) : !available ? (
              <CircleAlert size={15} aria-hidden="true" />
            ) : (
              <CircleCheck size={15} aria-hidden="true" />
            )}
            {label}: {available === undefined ? 'проверяем…' : available ? 'готово' : 'недоступно'}
          </li>
        ))}
        <li className={capabilities?.streamingSave === false ? 'capability-failed' : undefined}>
          {capabilities === undefined ? (
            <LoaderCircle size={15} aria-hidden="true" />
          ) : capabilities.streamingSave ? (
            <CircleCheck size={15} aria-hidden="true" />
          ) : (
            <CircleAlert size={15} aria-hidden="true" />
          )}
          Сохранение на диск:{' '}
          {capabilities === undefined
            ? 'проверяем…'
            : capabilities.streamingSave
              ? 'потоковый выбор файла доступен'
              : 'через память, до 128 МиБ'}
        </li>
      </ul>
      {capabilities && !capabilities.streamingSave && (
        <p>Файлы больше 128 МиБ восстановите в браузере с потоковым сохранением.</p>
      )}
      {capabilities?.streamingSave && (
        <p>Окончательная доступность записи проверяется при выборе места сохранения.</p>
      )}
    </section>
  );
}
