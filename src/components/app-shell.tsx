import {
  ArrowDownToLine,
  ArrowRight,
  ChevronRight,
  CircleHelp,
  Cloud,
  FolderClosed,
  HardDrive,
  LogOut,
  Send,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import type { JSX, ReactNode } from 'react';

import type { AppSession } from '@/application/session';

import { formatBytes } from './format';
import { ThemeControl } from './theme-control';

export type Section = 'files' | 'transfers' | 'about';

interface ShellProps {
  readonly children: ReactNode;
  readonly section: Section;
  readonly onNavigate: (section: Section) => void;
  readonly session?: AppSession;
  readonly busy?: boolean;
  readonly pendingCount?: number;
  readonly usedBytes?: number;
  readonly onConnect: () => void;
  readonly onLogout?: () => void;
}

export function Shell({
  children,
  section,
  onNavigate,
  session,
  busy = false,
  pendingCount = 0,
  usedBytes = 0,
  onConnect,
  onLogout,
}: ShellProps): JSX.Element {
  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        К содержимому
      </a>
      <aside className="sidebar">
        <Link className="brand" href="/" aria-label="Cloud TG — главная">
          <span className="brand-icon">
            <Cloud size={25} strokeWidth={2.3} aria-hidden="true" />
          </span>
          <span>
            cloud<span className="brand-light">tg</span>
            <span className="beta-badge">BETA</span>
          </span>
        </Link>
        <div className="workspace-label">ЛИЧНОЕ ПРОСТРАНСТВО</div>
        <nav aria-label="Основная навигация" className="navigation">
          <button
            className={section === 'files' ? 'nav-item active' : 'nav-item'}
            aria-label="Мой диск"
            type="button"
            aria-current={section === 'files' ? 'page' : undefined}
            onClick={() => {
              onNavigate('files');
            }}
          >
            <FolderClosed size={19} aria-hidden="true" />
            <span>Мой диск</span>
            <ChevronRight size={15} className="nav-chevron" aria-hidden="true" />
          </button>
          <button
            className={section === 'transfers' ? 'nav-item active' : 'nav-item'}
            aria-label="Передачи"
            type="button"
            aria-current={section === 'transfers' ? 'page' : undefined}
            onClick={() => {
              onNavigate('transfers');
            }}
          >
            <ArrowDownToLine size={19} aria-hidden="true" />
            <span>Передачи</span>
            {pendingCount > 0 && <span className="nav-count">{pendingCount}</span>}
          </button>
          <button
            className={section === 'about' ? 'nav-item active' : 'nav-item'}
            aria-label="Как это работает"
            type="button"
            aria-current={section === 'about' ? 'page' : undefined}
            onClick={() => {
              onNavigate('about');
            }}
          >
            <CircleHelp size={19} aria-hidden="true" />
            <span>Как это работает</span>
          </button>
        </nav>
        <div className="sidebar-bottom">
          <div className="storage-card">
            <span className="storage-icon">
              <HardDrive size={19} aria-hidden="true" />
            </span>
            <strong>Ваше хранилище</strong>
            <p>
              {session ? `${formatBytes(usedBytes)} в завершённых копиях` : 'Важное всегда с вами'}
            </p>
            <div className="storage-line" />
            <span className="storage-caption">
              <span className="status-dot" />
              {session?.mode === 'demo'
                ? 'Демонстрация'
                : session
                  ? 'Telegram подключён'
                  : 'Ожидает подключения'}
            </span>
          </div>
          <div className="sidebar-note">
            <ShieldCheck size={15} aria-hidden="true" />
            <span>Файлы напрямую в Telegram</span>
          </div>
          {session ? (
            <div className="account">
              <span className="avatar">
                {session.mode === 'demo' ? 'Д' : session.displayName.slice(0, 1).toUpperCase()}
              </span>
              <div>
                <strong>{session.displayName}</strong>
                <span>{session.mode === 'demo' ? 'Деморежим' : 'Личный аккаунт'}</span>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Выйти"
                title="Выйти"
                disabled={busy}
                onClick={onLogout}
              >
                <LogOut size={17} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button className="connect-sidebar" type="button" onClick={onConnect} disabled={busy}>
              <Send size={18} aria-hidden="true" />
              Подключить Telegram
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      </aside>
      <div className="main-area">
        <div className="topbar">
          <div className="breadcrumbs">
            <Cloud size={16} aria-hidden="true" />
            <span>Личное пространство</span>
            <ChevronRight size={13} aria-hidden="true" />
            <strong>
              {section === 'files'
                ? 'Мой диск'
                : section === 'transfers'
                  ? 'Передачи'
                  : 'Как это работает'}
            </strong>
          </div>
          <span className="topbar-caption">
            <span className="status-dot" />
            {session?.mode === 'demo'
              ? 'Деморежим'
              : session
                ? 'Подключено к Telegram'
                : 'Ваше личное облако'}
          </span>
          <ThemeControl />
          {session && (
            <div className="mobile-account">
              <span>{session.mode === 'demo' ? 'Деморежим' : session.displayName}</span>
              <button
                type="button"
                className="icon-button"
                aria-label="Выйти из аккаунта"
                title="Выйти"
                disabled={busy}
                onClick={onLogout}
              >
                <LogOut size={16} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
        <main id="main-content" className="main-content">
          {children}
        </main>
        <footer className="app-footer">
          <span>
            Cloud TG <span className="footer-dot">·</span> Место для важного
          </span>
          <span>
            Сделано для ваших файлов <Cloud size={13} aria-hidden="true" />
          </span>
        </footer>
      </div>
    </div>
  );
}
