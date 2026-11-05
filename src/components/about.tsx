import {
  ArrowDownToLine,
  CircleCheck,
  CloudUpload,
  FileStack,
  KeyRound,
  Monitor,
} from 'lucide-react';
import type { JSX } from 'react';

export function About(): JSX.Element {
  return (
    <section className="about-panel">
      <span className="eyebrow">ПРОСТО И ПОНЯТНО</span>
      <h2>
        Один файл в интерфейсе.
        <br />
        Несколько частей в Telegram.
      </h2>
      <p className="section-description">
        Cloud TG собирает резервную копию и помогает восстановить её без ручного объединения частей.
      </p>
      <div className="how-grid">
        <article>
          <span className="how-icon">
            <CloudUpload />
          </span>
          <span className="step-number">01</span>
          <h3>Выбираете файлы</h3>
          <p>
            Приложение разделяет их на части по 512 МиБ и последовательно отправляет в ваше
            «Избранное».
          </p>
        </article>
        <article>
          <span className="how-icon">
            <FileStack />
          </span>
          <span className="step-number">02</span>
          <h3>Сохраняете копию</h3>
          <p>
            Вместе с частями сохраняется описание: порядок сборки, размер и контрольные суммы
            SHA-256.
          </p>
        </article>
        <article>
          <span className="how-icon">
            <ArrowDownToLine />
          </span>
          <span className="step-number">03</span>
          <h3>Восстанавливаете</h3>
          <p>
            Cloud TG скачивает части, проверяет содержимое и собирает исходный файл на вашем
            компьютере.
          </p>
        </article>
      </div>
      <div className="about-notes">
        <div>
          <KeyRound />
          <p>
            <strong>Ваш аккаунт, ваше хранилище</strong>Файлы передаются напрямую в Telegram. Сессия
            хранится в этом браузере и даёт доступ к аккаунту. Выход завершает эту сессию.
          </p>
        </div>
        <div>
          <Monitor />
          <p>
            <strong>Вкладка должна оставаться открытой</strong>Фонового бэкапа при закрытом браузере
            нет. Для восстановления файлов больше 128 МиБ используйте Chrome или Edge на компьютере.
          </p>
        </div>
        <div>
          <CircleCheck />
          <p>
            <strong>Сначала проверьте восстановление</strong>В MVP нет дополнительного шифрования:
            копии доступны в «Избранном». Сохраните независимую копию важных файлов; не удаляйте
            части и описания в Telegram.
          </p>
        </div>
      </div>
    </section>
  );
}
