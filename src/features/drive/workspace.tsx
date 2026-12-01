'use client';
import {
  ArrowRight,
  CloudUpload,
  FolderClosed,
  HardDrive,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { JSX } from 'react';
import { useMemo, useRef, useState } from 'react';

import type { AppSession } from '@/application/session';
import { About } from '@/components/about';
import type { Section } from '@/components/app-shell';
import { sectionTitles, Shell } from '@/components/app-shell';
import { BrowserReadiness } from '@/components/browser-readiness';
import { formatBytes } from '@/components/format';
import { PendingUploads } from '@/components/pending-uploads';
import { StorageDeleteDialog } from '@/components/storage-delete-dialog';
import { TransferCard } from '@/components/transfer-card';
import { UploadLimitDialog } from '@/components/upload-limit-dialog';
import { MEMORY_DOWNLOAD_LIMIT } from '@/domain/constants';
import type { FolderCatalogEntry } from '@/domain/folder-manifest';
import type { BrowserCapabilities } from '@/infrastructure/browser-capabilities';

import { FileCatalogPanel } from './file-catalog-panel';
import { FolderBackupPanel, FolderBackupStatus } from './folder-backup-panel';
import { FolderBrowser } from './folder-browser';
import { FolderRestorePanel, FolderRestoreStatus } from './folder-restore-panel';
import { useDrive } from './use-drive';

const sectionSubtitles: Record<Section, string> = {
  files: 'Всё важное — в одном месте.',
  transfers: 'Каждая часть на своём месте.',
  about: 'От первой загрузки до восстановления.',
};

interface WorkspaceProps {
  readonly session: AppSession;
  readonly onConnect: () => void;
  readonly onLogout: () => void;
  readonly sessionBusy?: boolean;
  readonly capabilities: BrowserCapabilities | undefined;
}

export function Workspace({
  session,
  onConnect,
  onLogout,
  sessionBusy = false,
  capabilities,
}: WorkspaceProps): JSX.Element {
  const drive = useDrive(session);
  const { state } = drive;
  const [section, setSection] = useState<Section>('files');
  const [browsedFolder, setBrowsedFolder] = useState<FolderCatalogEntry>();
  const [dragging, setDragging] = useState(false);
  const [pendingUploadFiles, setPendingUploadFiles] = useState<readonly File[] | undefined>();
  const fileInput = useRef<HTMLInputElement>(null);
  const busy = state.transferring || sessionBusy;
  const folderView = section === 'files' ? browsedFolder : undefined;
  const showDrive = section === 'files' && !folderView;
  const pendingCount = state.pending.length + state.corrupt.length;
  const browserReady = Boolean(
    capabilities?.secureContext &&
    capabilities.webCrypto &&
    capabilities.webLocks &&
    capabilities.indexedDB,
  );
  const canUpload = state.storageAvailable && (session.mode === 'demo' || browserReady);
  const canChooseFolder =
    canUpload && capabilities?.directoryPicker === true && !state.folderCatalog.loading;
  const totals = useMemo(() => {
    let bytes = 0;
    let parts = 0;
    for (const entry of state.entries) {
      bytes += entry.size;
      parts += entry.partCount;
    }
    return { bytes, parts };
  }, [state.entries]);

  function chooseFiles(): void {
    fileInput.current?.click();
  }

  function chooseFolder(): void {
    setSection('files');
    setBrowsedFolder(undefined);
    drive.chooseFolder();
  }

  function backToFolderCatalog(): void {
    setBrowsedFolder(undefined);
    requestAnimationFrame(() => {
      document.getElementById('folder-restore-title')?.focus();
    });
  }

  function submitFiles(files: readonly File[]): void {
    if (!canUpload || files.length === 0) {
      return;
    }
    if (session.mode === 'telegram' && !capabilities?.streamingSave) {
      const oversized = files.filter((file) => file.size > MEMORY_DOWNLOAD_LIMIT);
      if (oversized.length > 0) {
        setPendingUploadFiles(files);
        return;
      }
    }
    drive.upload(files);
  }

  return (
    <Shell
      session={session}
      section={section}
      onNavigate={(nextSection) => {
        setSection(nextSection);
        if (nextSection === 'files') {
          setBrowsedFolder(undefined);
        }
      }}
      onConnect={onConnect}
      onLogout={onLogout}
      busy={busy || state.loading}
      pendingCount={pendingCount}
      usedBytes={totals.bytes}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        className="sr-only"
        aria-label="Файлы для резервного копирования"
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (files.length > 0) {
            submitFiles(files);
          }
        }}
      />
      {session.mode === 'demo' && (
        <div className="demo-banner">
          <span>
            <Sparkles size={15} aria-hidden="true" />
            <strong>Деморежим</strong>
            <span className="demo-description">
              Файлы только в памяти вкладки · до 32 МиБ на файл
            </span>
          </span>
          <button type="button" disabled={busy} onClick={onConnect}>
            Подключить Telegram
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      {!folderView && (
        <div className="page-heading">
          <div>
            <span className="eyebrow">ВАШЕ ЛИЧНОЕ ОБЛАКО</span>
            <h1>
              {sectionTitles[section]}
              <span className="heading-dot">.</span>
            </h1>
            <p>{sectionSubtitles[section]}</p>
          </div>
          {section !== 'about' && (
            <button
              type="button"
              className="button button-primary"
              onClick={chooseFiles}
              disabled={busy || state.loading || !canUpload}
            >
              <Plus size={18} aria-hidden="true" />
              Загрузить файлы
            </button>
          )}
        </div>
      )}
      {(state.error ?? state.notice) && (
        <div
          className={state.error ? 'message message-error' : 'message message-success'}
          role={state.error ? 'alert' : 'status'}
        >
          <span>{state.error ?? state.notice}</span>
          <button
            type="button"
            className="icon-button"
            onClick={drive.dismissMessage}
            aria-label="Закрыть уведомление"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {state.checkpointWarning && (
        <div className="message message-error" role="alert">
          <span>{state.checkpointWarning}</span>
        </div>
      )}
      {!folderView && <BrowserReadiness capabilities={capabilities} />}
      {state.deletionProgress && (
        <div className="message" role="status">
          <span>{state.deletionProgress}</span>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={drive.pause}
          >
            Остановить
          </button>
        </div>
      )}
      {state.folderProgress && (
        <FolderBackupStatus
          progress={state.folderProgress}
          transfer={state.progress}
          bytesPerSecond={state.bytesPerSecond}
          onPause={drive.pause}
        />
      )}
      {state.folderRestoreProgress && (
        <FolderRestoreStatus progress={state.folderRestoreProgress} onPause={drive.pause} />
      )}
      {state.progress && !state.folderProgress && (
        <TransferCard
          progress={state.progress}
          bytesPerSecond={state.bytesPerSecond}
          onPause={state.folderRestoreProgress ? undefined : drive.pause}
        />
      )}
      {section === 'about' && <About />}
      {folderView && (
        <FolderBrowser
          key={folderView.messageId}
          entry={folderView}
          transport={session.transport}
          busy={busy}
          onBack={backToFolderCatalog}
          onDownload={drive.restoreFolderFile}
        />
      )}
      {showDrive && (
        <>
          <div className="stats-grid">
            <article>
              <span className="stat-icon stat-blue">
                <FolderClosed size={21} aria-hidden="true" />
              </span>
              <div>
                <span>Всего файлов</span>
                <strong>
                  {state.entries.length}
                  <small>копий</small>
                </strong>
              </div>
              <span className="stat-corner">
                <ArrowRight size={17} aria-hidden="true" />
              </span>
            </article>
            <article>
              <span className="stat-icon stat-green">
                <HardDrive size={21} aria-hidden="true" />
              </span>
              <div>
                <span>Объём копий</span>
                <strong>{formatBytes(totals.bytes)}</strong>
              </div>
            </article>
            <article>
              <span className="stat-icon stat-purple">
                <ShieldCheck size={22} aria-hidden="true" />
              </span>
              <div>
                <span>Сохранено частей</span>
                <strong>
                  {totals.parts}
                  <small>с SHA-256</small>
                </strong>
              </div>
            </article>
          </div>
          <button
            type="button"
            className={dragging ? 'dropzone dragging' : 'dropzone'}
            onClick={chooseFiles}
            disabled={busy || state.loading || !canUpload}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => {
              setDragging(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              if (!busy && !state.loading && canUpload) {
                submitFiles(Array.from(event.dataTransfer.files));
              }
            }}
          >
            <span className="upload-cloud">
              <CloudUpload size={31} strokeWidth={1.5} aria-hidden="true" />
            </span>
            <span>
              <strong>Перетащите файлы сюда</strong>
              <span>
                или <span className="inline-link">выберите на компьютере</span>
              </span>
            </span>
            <span className="dropzone-note">
              {session.mode === 'demo'
                ? 'Демо · части по 1 МиБ'
                : 'Большие файлы разделим автоматически'}
              <ShieldCheck size={15} aria-hidden="true" />
            </span>
          </button>
          <FolderBackupPanel
            selection={state.folderSelection}
            supported={capabilities?.directoryPicker === true}
            busy={busy || state.loading || !canChooseFolder}
            demo={session.mode === 'demo'}
            onChoose={chooseFolder}
            onSelect={drive.selectFolderTarget}
            onSave={drive.saveFolder}
          />
          <FolderRestorePanel
            catalog={state.folderCatalog}
            report={state.folderRestoreReport}
            supported={capabilities?.directoryPicker}
            busy={busy}
            onRefresh={drive.refreshFolders}
            onBrowse={setBrowsedFolder}
            onRestore={drive.restoreFolder}
            onDelete={(entry) => {
              drive.prepareDeletion({ kind: 'folder', id: entry.id, name: entry.name });
            }}
          />
        </>
      )}
      <FileCatalogPanel
        visible={showDrive}
        entries={state.entries}
        transport={session.transport}
        busy={busy}
        loading={state.loading}
        onRefresh={drive.refresh}
        onRestore={drive.restore}
        onExport={drive.exportManifest}
        onDelete={drive.deleteBackups}
      />
      {showDrive && (
        <div className="drive-cleanup">
          <button
            type="button"
            className="button button-secondary button-small delete-action"
            disabled={busy || state.loading || state.folderCatalog.loading}
            onClick={() => {
              drive.prepareDeletion({ kind: 'drive' });
            }}
          >
            <Trash2 size={16} aria-hidden="true" />
            Очистить диск Cloud TG
          </button>
        </div>
      )}
      {(section === 'transfers' || (showDrive && pendingCount > 0)) && (
        <PendingUploads
          pending={state.pending}
          corrupt={state.corrupt}
          onChoose={chooseFiles}
          onChooseFolder={chooseFolder}
          canChooseFolder={canChooseFolder}
          onForget={drive.forgetCheckpoint}
          busy={busy || !canUpload}
        />
      )}
      {state.deletionPlan && (
        <StorageDeleteDialog
          plan={state.deletionPlan}
          demo={session.mode === 'demo'}
          onCancel={drive.cancelDeletion}
          onConfirm={drive.confirmDeletion}
        />
      )}
      {pendingUploadFiles && (
        <UploadLimitDialog
          files={pendingUploadFiles.filter((file) => file.size > MEMORY_DOWNLOAD_LIMIT)}
          onCancel={() => {
            setPendingUploadFiles(undefined);
          }}
          onContinue={() => {
            const files = pendingUploadFiles;
            setPendingUploadFiles(undefined);
            drive.upload(files);
          }}
        />
      )}
    </Shell>
  );
}
