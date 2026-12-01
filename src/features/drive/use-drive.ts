'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage } from '@/application/error-message';
import type { AppSession } from '@/application/session';
import type { StorageDeletionPlan } from '@/application/storage-deletion';
import { prepareStorageDeletion } from '@/application/storage-deletion';
import { MEBIBYTE } from '@/domain/constants';
import { assertNotAborted, BackupError, isAbort } from '@/domain/errors';
import type { FolderBackupProgress, FolderTarget } from '@/domain/folder-backup';
import { backupFolder } from '@/domain/folder-backup';
import type { FolderCatalogEntry, FolderFile } from '@/domain/folder-manifest';
import type { FolderRestoreProgress } from '@/domain/folder-restore';
import { loadFolderFileManifest, restoreFolder } from '@/domain/folder-restore';
import type { CatalogEntry, Manifest } from '@/domain/manifest';
import type { TransferProgress } from '@/domain/ports';
import { restoreBackup } from '@/domain/restore';
import type { DeletionScope } from '@/domain/storage-deletion';
import { uploadBackup } from '@/domain/upload';
import { hashFolderData } from '@/infrastructure/blob-hashing';
import { chooseDirectory, scanDirectory } from '@/infrastructure/directory';
import { chooseDownloadSink, saveBlob } from '@/infrastructure/download';
import { folderDestination } from '@/infrastructure/folder-destination';

import type { DriveState, FolderSelection } from './drive-state';
import {
  initialDriveState,
  NEW_FOLDER,
  readCheckpointState,
  selectSavedFolder,
} from './drive-state';
import { TransferSpeed } from './transfer-speed';

interface DriveActions {
  readonly state: DriveState;
  readonly refresh: () => void;
  readonly refreshFolders: () => void;
  readonly upload: (files: readonly File[]) => void;
  readonly chooseFolder: () => void;
  readonly selectFolderTarget: (id: string) => void;
  readonly saveFolder: () => void;
  readonly restoreFolder: (entry: FolderCatalogEntry) => void;
  readonly restoreFolderFile: (file: FolderFile) => void;
  readonly restore: (entry: CatalogEntry) => void;
  readonly exportManifest: (entry: CatalogEntry) => void;
  readonly deleteBackups: (entries: readonly CatalogEntry[]) => void;
  readonly prepareDeletion: (scope: DeletionScope) => void;
  readonly confirmDeletion: () => void;
  readonly cancelDeletion: () => void;
  readonly forgetCheckpoint: (id: string) => void;
  readonly pause: () => void;
  readonly dismissMessage: () => void;
}

export function useDrive(session: AppSession): DriveActions {
  const [state, setState] = useState(initialDriveState);
  const activeOperation = useRef<AbortController | undefined>(undefined);
  const lifetime = useRef<AbortController>(null);
  const transferSpeed = useRef(new TransferSpeed());
  const lastProgress = useRef<
    (Pick<TransferProgress, 'name' | 'stage' | 'part'> & { readonly time: number }) | undefined
  >(undefined);

  const reportError = useCallback((error: unknown, abortNotice = 'Операция остановлена.'): void => {
    if (!lifetime.current) {
      return;
    }
    const stopped = isAbort(error);
    setState((current) => ({
      ...current,
      error: stopped ? undefined : errorMessage(error),
      notice: stopped ? abortNotice : undefined,
    }));
  }, []);

  const load = useCallback(
    async (signal: AbortSignal): Promise<void> => {
      const [catalog, checkpoints] = await Promise.all([
        session.transport.listBackups(signal).then(
          (entries) => ({ entries }),
          (error: unknown) => ({ error: errorMessage(error) }),
        ),
        readCheckpointState(session),
      ]);
      if (!signal.aborted) {
        setState((current) => ({
          ...current,
          ...catalog,
          ...checkpoints,
          loading: false,
        }));
      }
    },
    [session],
  );

  const loadFolders = useCallback(
    async (signal: AbortSignal): Promise<void> => {
      try {
        const entries = await session.transport.listFolders(signal);
        if (!signal.aborted) {
          setState((current) => ({
            ...current,
            folderCatalog: { entries, loading: false, error: undefined },
          }));
        }
      } catch (error) {
        if (!signal.aborted) {
          setState((current) => ({
            ...current,
            folderCatalog: { ...current.folderCatalog, loading: false, error: errorMessage(error) },
          }));
        }
      }
    },
    [session],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    load(controller.signal).catch((error: unknown) => {
      if (controller.signal.aborted) {
        return;
      }
      reportError(error);
      setState((current) => ({ ...current, loading: false }));
    });
    loadFolders(controller.signal).catch(reportError);
    return (): void => {
      lifetime.current = null;
      controller.abort();
      activeOperation.current?.abort();
    };
  }, [load, loadFolders, reportError]);

  useEffect(() => {
    if (!state.transferring) {
      return;
    }
    const timer = window.setInterval(() => {
      if (!lifetime.current) {
        return;
      }
      const bytesPerSecond = transferSpeed.current.read(performance.now());
      setState((current) =>
        current.bytesPerSecond === bytesPerSecond ? current : { ...current, bytesPerSecond },
      );
    }, 500);
    return (): void => {
      window.clearInterval(timer);
    };
  }, [state.transferring]);

  function updateProgress(progress: TransferProgress): void {
    const now = performance.now();
    transferSpeed.current.update(progress, now);
    const previous = lastProgress.current;
    if (
      previous?.stage === progress.stage &&
      previous.name === progress.name &&
      previous.part === progress.part &&
      now - previous.time < 100 &&
      progress.completedBytes < progress.totalBytes
    ) {
      return;
    }
    lastProgress.current = {
      time: now,
      name: progress.name,
      stage: progress.stage,
      part: progress.part,
    };
    if (lifetime.current) {
      setState((current) => ({
        ...current,
        progress,
        bytesPerSecond:
          current.progress?.stage === progress.stage && current.progress.name === progress.name
            ? current.bytesPerSecond
            : undefined,
      }));
    }
  }

  function updateFolderProgress(
    activity:
      | { readonly folderProgress: FolderBackupProgress }
      | { readonly folderRestoreProgress: FolderRestoreProgress | 'loading' },
  ): void {
    transferSpeed.current.reset();
    lastProgress.current = undefined;
    if (lifetime.current) {
      setState((current) => ({
        ...current,
        ...activity,
        progress: undefined,
        bytesPerSecond: undefined,
      }));
    }
  }

  async function runOperation<T>(
    action: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | undefined> {
    const sessionSignal = lifetime.current?.signal;
    if (activeOperation.current || !sessionSignal) {
      return undefined;
    }
    const controller = new AbortController();
    activeOperation.current = controller;
    transferSpeed.current.reset();
    lastProgress.current = undefined;
    setState((current) => ({
      ...current,
      transferring: true,
      bytesPerSecond: undefined,
      error: undefined,
      notice: undefined,
    }));

    let result: T;
    try {
      // File and directory pickers must start within the original click.
      result = await action(controller.signal);
    } finally {
      const checkpoints = sessionSignal.aborted ? undefined : await readCheckpointState(session);
      activeOperation.current = undefined;
      transferSpeed.current.reset();
      if (!sessionSignal.aborted) {
        setState((current) => ({
          ...current,
          ...checkpoints,
          transferring: false,
          progress: undefined,
          folderProgress: undefined,
          folderRestoreProgress: undefined,
          deletionProgress: undefined,
          bytesPerSecond: undefined,
        }));
      }
    }
    return controller.signal.aborted ? undefined : result;
  }

  function addFiles(entries: readonly CatalogEntry[]): void {
    if (lifetime.current && entries.length > 0) {
      const ids = new Set(entries.map((entry) => entry.id));
      setState((current) => ({
        ...current,
        entries: [...entries, ...current.entries.filter((entry) => !ids.has(entry.id))],
      }));
    }
  }

  async function performChooseFolder(signal: AbortSignal): Promise<void> {
    const directory = await chooseDirectory();
    if (!directory || signal.aborted) {
      return;
    }
    const entries = await session.transport.listFolders(signal);
    const targets = entries.map((latest) => ({ id: latest.id, name: latest.name, latest }));
    assertNotAborted(signal);
    if (lifetime.current) {
      setState((current) => ({
        ...current,
        folderCatalog: { entries, loading: false, error: undefined },
        folderSelection: { directory, targets, targetId: targets.length === 0 ? NEW_FOLDER : '' },
      }));
    }
  }

  async function performFolderBackup(
    selection: FolderSelection,
    target: FolderTarget,
    signal: AbortSignal,
  ): Promise<void> {
    function rememberTarget(folder: FolderTarget): void {
      if (lifetime.current) {
        setState((current) => selectSavedFolder(current, folder));
      }
    }
    rememberTarget(target);
    updateFolderProgress({ folderProgress: { stage: 'scanning', uploaded: 0, reused: 0 } });
    const added: CatalogEntry[] = [];
    try {
      const source = await scanDirectory(selection.directory, signal);
      assertNotAborted(signal);
      const result = await backupFolder(source, target, session.transport, session.checkpoints, {
        signal,
        hash: hashFolderData,
        knownBackups: state.entries,
        ...(session.mode === 'demo' ? { chunkSize: MEBIBYTE, maxFileSize: 32 * MEBIBYTE } : {}),
        onFolder(latest: FolderCatalogEntry) {
          rememberTarget({ id: latest.id, name: latest.name, latest });
        },
        onFile(entry) {
          added.push(entry);
        },
        onProgress(folderProgress) {
          updateFolderProgress({ folderProgress });
        },
        onTransferProgress: updateProgress,
      });
      if (lifetime.current) {
        const status = result.saved ? 'Копия папки сохранена.' : 'Копия папки актуальна.';
        setState((current) => ({
          ...current,
          notice: `${status} Загружено файлов: ${String(result.uploaded)}. Уже были в копии: ${String(result.reused)}.`,
        }));
      }
    } catch (error) {
      if (lifetime.current) {
        if (signal.aborted || isAbort(error)) {
          setState((current) => ({
            ...current,
            notice:
              'Копирование папки приостановлено. Чтобы продолжить, запустите ту же копию снова.',
          }));
        } else {
          reportError(error);
        }
      }
    } finally {
      addFiles(added.toReversed());
    }
  }

  async function performFolderRestore(
    entry: FolderCatalogEntry,
    signal: AbortSignal,
  ): Promise<void> {
    function reportFailure(error: unknown): void {
      if (!lifetime.current) {
        return;
      }
      if (signal.aborted || isAbort(error)) {
        setState((current) => ({
          ...current,
          notice:
            'Восстановление приостановлено. Для продолжения выберите ту же копию и папку назначения.',
        }));
      } else {
        reportError(error);
      }
    }

    try {
      const directory = await chooseDirectory('readwrite');
      if (!directory) {
        return;
      }
      assertNotAborted(signal);
      if (lifetime.current) {
        setState((current) => ({
          ...current,
          folderRestoreProgress: 'loading',
          folderRestoreReport: undefined,
        }));
      }
      const manifest = await session.transport.loadFolderManifest(entry, signal);
      const result = await restoreFolder(
        manifest,
        session.transport,
        folderDestination(directory),
        {
          signal,
          onProgress(folderRestoreProgress) {
            updateFolderProgress({ folderRestoreProgress });
          },
          onTransferProgress: updateProgress,
        },
      );
      if (lifetime.current) {
        setState((current) => ({
          ...current,
          folderRestoreReport: {
            name: manifest.name,
            destination: directory.name,
            status: result.status,
            summary: result,
          },
        }));
      }
      if (result.status === 'stopped') {
        reportFailure(result.error);
      }
    } catch (error) {
      reportFailure(error);
    }
  }

  async function performUpload(files: readonly File[], signal: AbortSignal): Promise<void> {
    let count = 0;
    for (const file of files) {
      if (session.mode === 'demo' && file.size > 32 * MEBIBYTE) {
        throw new BackupError(
          'LIMIT',
          'В деморежиме можно проверить файлы до 32 МиБ. Для больших файлов подключите Telegram.',
        );
      }
      const entry = await uploadBackup(file, session.transport, session.checkpoints, {
        signal,
        onProgress: updateProgress,
        ...(session.mode === 'demo' ? { chunkSize: MEBIBYTE } : {}),
      });
      count += 1;
      addFiles([entry]);
    }
    if (lifetime.current) {
      setState((current) => ({
        ...current,
        notice: `Сохранено файлов: ${String(count)}. Копии готовы к восстановлению.`,
      }));
    }
  }

  async function performRestore(
    entry: CatalogEntry,
    signal: AbortSignal,
    folderFile?: FolderFile,
  ): Promise<void> {
    // A save picker requires the original user gesture, before any Telegram request.
    const sink = await chooseDownloadSink(entry.name, entry.size);
    let manifest: Manifest;
    try {
      manifest = folderFile
        ? await loadFolderFileManifest(folderFile, session.transport, signal)
        : await session.transport.loadManifest(entry, signal);
    } catch (error) {
      await sink.abort().catch(reportError);
      throw error;
    }
    await restoreBackup(manifest, session.transport, sink, {
      signal,
      onProgress: updateProgress,
      ...(folderFile ? { expectedSha256: folderFile.sha256 } : {}),
    });
    if (lifetime.current) {
      setState((current) => ({
        ...current,
        notice: 'Файл восстановлен. Все контрольные суммы совпали.',
      }));
    }
  }

  async function performExport(entry: CatalogEntry, signal: AbortSignal): Promise<void> {
    const manifest = await session.transport.loadManifest(entry, signal);
    assertNotAborted(signal);
    saveBlob(
      new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }),
      `${manifest.id}.cloudtg.json`,
    );
  }

  async function performDelete(
    entries: readonly CatalogEntry[],
    signal: AbortSignal,
  ): Promise<void> {
    let deleted = 0;
    let failed = 0;
    let firstError: unknown;
    let cleanupFailed = false;
    let stopped = false;
    for (const entry of entries) {
      try {
        assertNotAborted(signal);
        await session.transport.deleteBackup(entry, signal);
      } catch (error) {
        if (signal.aborted || isAbort(error)) {
          stopped = true;
          break;
        }
        failed += 1;
        firstError ??= error;
        continue;
      }
      deleted += 1;
      if (lifetime.current) {
        setState((current) => ({
          ...current,
          entries: current.entries.filter((item) => item.id !== entry.id),
        }));
      }
      try {
        await session.checkpoints.remove(entry.id);
      } catch {
        cleanupFailed = true;
      }
    }
    const refreshSignal = lifetime.current?.signal;
    if (!refreshSignal) {
      return;
    }
    if (stopped || failed > 0) {
      // Some remote documents may already have been deleted. Use the session's live signal.
      await load(refreshSignal);
    }
    if (refreshSignal.aborted) {
      return;
    }
    let notice = `Удалено файлов: ${String(deleted)}.`;
    if (stopped) {
      notice = `Удаление остановлено. ${notice}`;
    } else if (deleted === 1 && entries.length === 1 && entries[0]) {
      notice = `Копия «${entries[0].name}» удалена.`;
    }
    const warnings: string[] = [];
    if (failed > 0) {
      warnings.push(`Не удалось удалить файлов: ${String(failed)}. ${errorMessage(firstError)}`);
    }
    if (cleanupFailed) {
      warnings.push('Не удалось очистить локальный прогресс.');
    }
    setState((current) => ({
      ...current,
      notice,
      error: warnings.length > 0 ? [notice, ...warnings].join(' ') : current.error,
    }));
  }

  function showDeletionProgress(progress: string, remaining?: number): void {
    if (lifetime.current) {
      setState((current) => ({
        ...current,
        deletionProgress:
          remaining === undefined
            ? progress
            : `Telegram ограничил запросы. Продолжим через ${String(remaining)} с.`,
      }));
    }
  }

  async function prepareDeletion(scope: DeletionScope): Promise<void> {
    const plan = await runOperation(async (signal) => {
      const progress = 'Проверяем документы для удаления…';
      showDeletionProgress(progress);
      try {
        return await prepareStorageDeletion(
          scope,
          session.transport,
          session.checkpoints,
          signal,
          (remaining) => {
            showDeletionProgress(progress, remaining);
          },
        );
      } catch (error) {
        if (!isAbort(error)) {
          throw error;
        }
        if (lifetime.current) {
          setState((current) => ({ ...current, notice: 'Проверка остановлена.' }));
        }
        return undefined;
      }
    });
    if (plan) {
      const { files, folders, parts } = plan.counts;
      if (files + folders + parts + plan.checkpointCount === 0) {
        const message = plan.checkpointsUnavailable
          ? 'Документы для удаления не найдены. Локальный прогресс недоступен.'
          : 'Документы и записи прогресса для удаления не найдены.';
        setState((current) => ({ ...current, notice: message }));
      } else {
        setState((current) => ({ ...current, deletionPlan: plan }));
      }
    }
  }

  async function performStorageDeletion(
    plan: StorageDeletionPlan,
    signal: AbortSignal,
  ): Promise<void> {
    const total = plan.counts.parts + plan.counts.files + plan.counts.folders;
    const initialProgress =
      total === 0 ? 'Очищаем записи прогресса…' : 'Сверяем подтверждённые документы…';
    setState((current) => ({
      ...current,
      deletionPlan: undefined,
      deletionProgress: initialProgress,
      folderSelection: undefined,
      folderRestoreReport: undefined,
    }));
    let deleted = 0;
    function showProgress(remaining?: number): void {
      const progress =
        deleted === 0
          ? initialProgress
          : `Удалено ${String(deleted)} из ${String(total)} документов`;
      showDeletionProgress(progress, remaining);
    }
    const outcome = await plan
      .run(
        signal,
        (count) => {
          deleted = count;
          showProgress();
        },
        showProgress,
      )
      .then(
        (result) => ({ result }),
        (error: unknown) => ({ error }),
      );
    const refreshSignal = lifetime.current?.signal;
    if (!refreshSignal) {
      return;
    }
    await Promise.all([load(refreshSignal), loadFolders(refreshSignal)]);
    if (refreshSignal.aborted) {
      return;
    }
    if ('error' in outcome) {
      const count = `Подтверждено удаление документов: ${String(deleted)}.`;
      if (signal.aborted || isAbort(outcome.error)) {
        setState((current) => ({
          ...current,
          notice: `Удаление остановлено. ${count} Запустите проверку снова для оставшихся.`,
        }));
      } else {
        setState((current) => ({
          ...current,
          error: `Удаление прервано. ${count} ${errorMessage(outcome.error)}`,
        }));
      }
      return;
    }
    const { messageIds, clearedCheckpoints, cleanupFailed } = outcome.result;
    const removed = new Set(messageIds);
    setState((current) => ({
      ...current,
      entries: current.entries.filter((entry) => !removed.has(entry.messageId)),
      folderCatalog: {
        ...current.folderCatalog,
        entries: current.folderCatalog.entries.filter((entry) => !removed.has(entry.messageId)),
      },
      notice: `Удалено документов: ${String(outcome.result.deleted)}. Очищено записей прогресса: ${String(clearedCheckpoints)}.`,
      error: cleanupFailed
        ? 'Документы удалены. Проверьте доступ к локальному прогрессу и повторите очистку записей.'
        : current.error,
    }));
  }

  return {
    state,
    refresh(): void {
      if (!lifetime.current || activeOperation.current || state.loading) {
        return;
      }
      setState((current) => ({ ...current, loading: true, error: undefined }));
      load(lifetime.current.signal).catch((error: unknown) => {
        reportError(error);
        setState((current) => ({ ...current, loading: false }));
      });
    },
    refreshFolders(): void {
      if (!lifetime.current || activeOperation.current || state.folderCatalog.loading) {
        return;
      }
      setState((current) => ({
        ...current,
        folderCatalog: { ...current.folderCatalog, loading: true, error: undefined },
      }));
      loadFolders(lifetime.current.signal).catch(reportError);
    },
    upload(files): void {
      if (!state.storageAvailable) {
        reportError(
          new BackupError('STORAGE', 'Локальный прогресс недоступен. Загрузка остановлена.'),
        );
        return;
      }
      runOperation((signal) => performUpload(files, signal)).catch((error: unknown) => {
        reportError(error, 'Загрузка остановлена. Чтобы продолжить, выберите тот же файл.');
      });
    },
    chooseFolder(): void {
      if (state.storageAvailable && !state.loading && !state.folderCatalog.loading) {
        runOperation(performChooseFolder).catch(reportError);
      }
    },
    selectFolderTarget(targetId): void {
      if (activeOperation.current) {
        return;
      }
      setState((current) =>
        current.folderSelection
          ? { ...current, folderSelection: { ...current.folderSelection, targetId } }
          : current,
      );
    },
    saveFolder(): void {
      const selection = state.folderSelection;
      if (!selection || !state.storageAvailable || state.loading || state.folderCatalog.loading) {
        return;
      }
      const target =
        selection.targetId === NEW_FOLDER
          ? { id: crypto.randomUUID(), name: selection.directory.name }
          : selection.targets.find((item) => item.id === selection.targetId);
      if (!target) {
        return;
      }
      runOperation((signal) => performFolderBackup(selection, target, signal)).catch(reportError);
    },
    restoreFolder(entry): void {
      if (entry.fileCount !== null && !state.folderCatalog.loading) {
        runOperation((signal) => performFolderRestore(entry, signal)).catch(reportError);
      }
    },
    restoreFolderFile(file): void {
      runOperation((signal) => performRestore(file.backup, signal, file)).catch(reportError);
    },
    restore(entry): void {
      runOperation((signal) => performRestore(entry, signal)).catch(reportError);
    },
    exportManifest(entry): void {
      runOperation((signal) => performExport(entry, signal)).catch(reportError);
    },
    deleteBackups(entries): void {
      if (entries.length > 0) {
        runOperation((signal) => performDelete(entries, signal)).catch(reportError);
      }
    },
    prepareDeletion(scope): void {
      prepareDeletion(scope).catch(reportError);
    },
    confirmDeletion(): void {
      const plan = state.deletionPlan;
      if (plan) {
        runOperation((signal) => performStorageDeletion(plan, signal)).catch(reportError);
      }
    },
    cancelDeletion(): void {
      setState((current) => ({ ...current, deletionPlan: undefined }));
    },
    forgetCheckpoint(id): void {
      runOperation(() => session.checkpoints.remove(id)).catch(reportError);
    },
    pause(): void {
      activeOperation.current?.abort();
    },
    dismissMessage(): void {
      setState((current) => ({ ...current, error: undefined, notice: undefined }));
    },
  };
}
