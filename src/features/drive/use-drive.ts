'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage } from '@/application/error-message';
import type { AppSession } from '@/application/session';
import type { StorageDeletionPlan } from '@/application/storage-deletion';
import { prepareStorageDeletion } from '@/application/storage-deletion';
import { MEBIBYTE } from '@/domain/constants';
import { assertNotAborted, isAbort } from '@/domain/errors';
import type { FolderBackupProgress, FolderTarget } from '@/domain/folder-backup';
import { backupFolder } from '@/domain/folder-backup';
import type { FolderCatalogEntry, FolderFile } from '@/domain/folder-manifest';
import type { FolderRestoreProgress, FolderRestoreSummary } from '@/domain/folder-restore';
import { loadFolderFileManifest, restoreFolder } from '@/domain/folder-restore';
import type { CatalogEntry } from '@/domain/manifest';
import type { Checkpoint, CheckpointInspection, TransferProgress } from '@/domain/ports';
import { restoreBackup } from '@/domain/restore';
import type { DeletionScope } from '@/domain/storage-deletion';
import { uploadBackup } from '@/domain/upload';
import { hashFolderData } from '@/infrastructure/blob-hashing';
import { chooseDirectory, scanDirectory } from '@/infrastructure/directory';
import { chooseDownloadSink, saveBlob } from '@/infrastructure/download';
import { folderDestination } from '@/infrastructure/folder-destination';

import { TransferSpeed } from './transfer-speed';

export const NEW_FOLDER = 'new';

export interface FolderSelection {
  readonly directory: FileSystemDirectoryHandle;
  readonly targets: readonly FolderTarget[];
  readonly targetId: string;
}

export interface FolderCatalog {
  readonly entries: readonly FolderCatalogEntry[];
  readonly loading: boolean;
  readonly error: string | undefined;
}

export interface FolderRestoreReport {
  readonly name: string;
  readonly destination: string;
  readonly status: 'finished' | 'stopped';
  readonly summary: FolderRestoreSummary;
}

export interface DriveState {
  readonly entries: readonly CatalogEntry[];
  readonly pending: readonly Checkpoint[];
  readonly corrupt: CheckpointInspection['corrupt'];
  readonly storageAvailable: boolean;
  readonly checkpointWarning: string | undefined;
  readonly loading: boolean;
  readonly transferring: boolean;
  readonly progress: TransferProgress | undefined;
  readonly folderProgress: FolderBackupProgress | undefined;
  readonly folderSelection: FolderSelection | undefined;
  readonly folderCatalog: FolderCatalog;
  readonly folderRestoreProgress: FolderRestoreProgress | 'loading' | undefined;
  readonly folderRestoreReport: FolderRestoreReport | undefined;
  readonly deletionPlan: StorageDeletionPlan | undefined;
  readonly deletionProgress: string | undefined;
  readonly bytesPerSecond: number | undefined;
  readonly error: string | undefined;
  readonly notice: string | undefined;
}

export interface DriveActions {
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
  const [state, setState] = useState<DriveState>({
    entries: [],
    pending: [],
    corrupt: [],
    storageAvailable: true,
    checkpointWarning: undefined,
    loading: true,
    transferring: false,
    progress: undefined,
    folderProgress: undefined,
    folderSelection: undefined,
    folderCatalog: { entries: [], loading: true, error: undefined },
    folderRestoreProgress: undefined,
    folderRestoreReport: undefined,
    deletionPlan: undefined,
    deletionProgress: undefined,
    bytesPerSecond: undefined,
    error: undefined,
    notice: undefined,
  });
  const activeOperation = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);
  const transferSpeed = useRef(new TransferSpeed());
  const lastProgress = useRef<
    | { readonly time: number; readonly stage: TransferProgress['stage']; readonly part: number }
    | undefined
  >(undefined);

  const reportError = useCallback((error: unknown): void => {
    if (!mounted.current) {
      return;
    }
    setState((current) => ({
      ...current,
      error: isAbort(error) ? undefined : errorMessage(error),
      notice: isAbort(error)
        ? 'Операция остановлена. Загрузку можно продолжить, выбрав тот же файл.'
        : undefined,
    }));
  }, []);

  const load = useCallback(
    async (signal: AbortSignal): Promise<void> => {
      const [catalog, checkpoints] = await Promise.allSettled([
        session.transport.listBackups(signal),
        session.checkpoints.inspect(session.transport.accountId),
      ]);
      if (!signal.aborted && mounted.current) {
        setState((current) => ({
          ...current,
          entries: catalog.status === 'fulfilled' ? catalog.value : current.entries,
          pending: checkpoints.status === 'fulfilled' ? checkpoints.value.valid : [],
          corrupt: checkpoints.status === 'fulfilled' ? checkpoints.value.corrupt : [],
          storageAvailable: checkpoints.status === 'fulfilled',
          checkpointWarning:
            checkpoints.status === 'rejected'
              ? 'Локальный прогресс недоступен. Новые загрузки остановлены; готовые копии можно восстановить.'
              : checkpoints.value.corrupt.length > 0
                ? `Найдено повреждённых записей прогресса: ${String(checkpoints.value.corrupt.length)}. Удалите их в разделе «Передачи».`
                : undefined,
          error: catalog.status === 'rejected' ? errorMessage(catalog.reason) : current.error,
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
        if (!signal.aborted && mounted.current) {
          setState((current) => ({
            ...current,
            folderCatalog: { entries, loading: false, error: undefined },
          }));
        }
      } catch (error) {
        if (!signal.aborted && mounted.current) {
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
    mounted.current = true;
    const controller = new AbortController();
    load(controller.signal).catch((error: unknown) => {
      if (controller.signal.aborted) {
        return;
      }
      reportError(error);
      setState((current) => ({ ...current, loading: false }));
    });
    loadFolders(controller.signal).catch(reportError);
    return (): void => {
      mounted.current = false;
      controller.abort();
      activeOperation.current?.abort();
    };
  }, [load, loadFolders, reportError]);

  useEffect(() => {
    if (!state.transferring) {
      return;
    }
    const timer = window.setInterval(() => {
      if (!mounted.current) {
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
      previous.part === progress.part &&
      now - previous.time < 100 &&
      progress.completedBytes < progress.totalBytes
    ) {
      return;
    }
    lastProgress.current = { time: now, stage: progress.stage, part: progress.part };
    if (mounted.current) {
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
    if (mounted.current) {
      setState((current) => ({
        ...current,
        ...activity,
        progress: undefined,
        bytesPerSecond: undefined,
      }));
    }
  }

  function begin(): AbortController | undefined {
    if (activeOperation.current) {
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
    return controller;
  }

  async function finish(controller: AbortController): Promise<void> {
    try {
      if (mounted.current) {
        try {
          const inspection = await session.checkpoints.inspect(session.transport.accountId);
          setState((current) => ({
            ...current,
            pending: inspection.valid,
            corrupt: inspection.corrupt,
            storageAvailable: true,
            checkpointWarning:
              inspection.corrupt.length > 0
                ? `Найдено повреждённых записей прогресса: ${String(inspection.corrupt.length)}. Удалите их в разделе «Передачи».`
                : undefined,
          }));
        } catch {
          setState((current) => ({
            ...current,
            pending: [],
            corrupt: [],
            storageAvailable: false,
            checkpointWarning:
              'Локальный прогресс недоступен. Новые загрузки остановлены; готовые копии можно восстановить.',
          }));
        }
      }
    } finally {
      if (activeOperation.current === controller) {
        activeOperation.current = undefined;
        transferSpeed.current.reset();
      }
      if (mounted.current) {
        setState((current) => ({
          ...current,
          transferring: false,
          progress: undefined,
          folderProgress: undefined,
          folderRestoreProgress: undefined,
          deletionProgress: undefined,
          bytesPerSecond: undefined,
        }));
      }
    }
  }

  function addFiles(entries: readonly CatalogEntry[]): void {
    if (mounted.current && entries.length > 0) {
      const ids = new Set(entries.map((entry) => entry.id));
      setState((current) => ({
        ...current,
        entries: [...entries, ...current.entries.filter((entry) => !ids.has(entry.id))],
      }));
    }
  }

  async function performChooseFolder(): Promise<void> {
    if (!state.storageAvailable || state.loading || state.folderCatalog.loading) {
      return;
    }
    const controller = begin();
    if (!controller) {
      return;
    }
    try {
      const directory = await chooseDirectory();
      if (!directory || controller.signal.aborted) {
        return;
      }
      const entries = await session.transport.listFolders(controller.signal);
      const targets = entries.map((latest) => ({ id: latest.id, name: latest.name, latest }));
      assertNotAborted(controller.signal);
      if (mounted.current) {
        setState((current) => ({
          ...current,
          folderCatalog: { entries, loading: false, error: undefined },
          folderSelection: { directory, targets, targetId: targets.length === 0 ? NEW_FOLDER : '' },
        }));
      }
    } catch (error) {
      reportError(error);
    } finally {
      await finish(controller);
    }
  }

  async function performFolderBackup(): Promise<void> {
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
    const controller = begin();
    if (!controller) {
      return;
    }
    const { signal } = controller;
    // Keep the ID for a retry even when Telegram's search has not indexed a new draft yet.
    function rememberTarget(folder: FolderTarget): void {
      if (mounted.current) {
        setState((current) => {
          if (!current.folderSelection) {
            return current;
          }
          return {
            ...current,
            folderCatalog: folder.latest
              ? {
                  ...current.folderCatalog,
                  entries: [
                    folder.latest,
                    ...current.folderCatalog.entries.filter((entry) => entry.id !== folder.id),
                  ],
                }
              : current.folderCatalog,
            folderSelection: {
              ...current.folderSelection,
              targets: [
                folder,
                ...current.folderSelection.targets.filter((item) => item.id !== folder.id),
              ],
              targetId: folder.id,
            },
          };
        });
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
      if (mounted.current) {
        const status = result.saved ? 'Копия папки сохранена.' : 'Копия папки актуальна.';
        setState((current) => ({
          ...current,
          notice: `${status} Загружено файлов: ${String(result.uploaded)}. Уже были в копии: ${String(result.reused)}.`,
        }));
      }
    } catch (error) {
      if (mounted.current) {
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
      await finish(controller);
    }
  }

  async function performFolderRestore(entry: FolderCatalogEntry): Promise<void> {
    if (entry.fileCount === null || state.folderCatalog.loading) {
      return;
    }
    const controller = begin();
    if (!controller) {
      return;
    }
    const { signal } = controller;
    function reportFailure(error: unknown): void {
      if (!mounted.current) {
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
      if (mounted.current) {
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
      if (mounted.current) {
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
    } finally {
      await finish(controller);
    }
  }

  async function performUpload(files: readonly File[]): Promise<void> {
    if (!state.storageAvailable) {
      reportError(new Error('Локальный прогресс недоступен. Загрузка остановлена.'));
      return;
    }
    const controller = begin();
    if (!controller) {
      return;
    }
    try {
      let count = 0;
      for (const file of files) {
        if (session.mode === 'demo' && file.size > 32 * MEBIBYTE) {
          throw new Error('DEMO_SIZE_LIMIT');
        }
        const entry = await uploadBackup(file, session.transport, session.checkpoints, {
          signal: controller.signal,
          onProgress: updateProgress,
          ...(session.mode === 'demo' ? { chunkSize: MEBIBYTE } : {}),
        });
        count += 1;
        addFiles([entry]);
      }
      if (mounted.current) {
        setState((current) => ({
          ...current,
          notice: `Сохранено файлов: ${String(count)}. Копии готовы к восстановлению.`,
        }));
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'DEMO_SIZE_LIMIT') {
        setState((current) => ({
          ...current,
          error:
            'В деморежиме можно проверить файлы до 32 МиБ. Для больших файлов подключите Telegram.',
        }));
      } else {
        reportError(error);
      }
    } finally {
      await finish(controller);
    }
  }

  async function performRestore(entry: CatalogEntry, folderFile?: FolderFile): Promise<void> {
    const controller = begin();
    if (!controller) {
      return;
    }
    // A save picker requires the original user gesture, before any Telegram request.
    let sink: Awaited<ReturnType<typeof chooseDownloadSink>> | undefined;
    try {
      sink = await chooseDownloadSink(entry.name, entry.size);
      const manifest = folderFile
        ? await loadFolderFileManifest(folderFile, session.transport, controller.signal)
        : await session.transport.loadManifest(entry, controller.signal);
      const destination = sink;
      sink = undefined;
      await restoreBackup(manifest, session.transport, destination, {
        signal: controller.signal,
        onProgress: updateProgress,
        ...(folderFile ? { expectedSha256: folderFile.sha256 } : {}),
      });
      if (mounted.current) {
        setState((current) => ({
          ...current,
          notice: 'Файл восстановлен. Все контрольные суммы совпали.',
        }));
      }
    } catch (error) {
      if (sink) {
        await sink.abort().catch(reportError);
      }
      reportError(error);
    } finally {
      await finish(controller);
    }
  }

  async function performExport(entry: CatalogEntry): Promise<void> {
    const controller = begin();
    if (!controller) {
      return;
    }
    try {
      const manifest = await session.transport.loadManifest(entry, controller.signal);
      saveBlob(
        new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }),
        `${manifest.id}.cloudtg.json`,
      );
    } catch (error) {
      reportError(error);
    } finally {
      await finish(controller);
    }
  }

  async function performDelete(entries: readonly CatalogEntry[]): Promise<void> {
    if (entries.length === 0) {
      return;
    }
    const controller = begin();
    if (!controller) {
      return;
    }
    let deleted = 0;
    let failed = 0;
    let firstError: unknown;
    let cleanupFailed = 0;
    try {
      for (const entry of entries) {
        if (controller.signal.aborted) {
          break;
        }
        try {
          await session.transport.deleteBackup(entry, controller.signal);
          deleted += 1;
          if (mounted.current) {
            setState((current) => ({
              ...current,
              entries: current.entries.filter((item) => item.id !== entry.id),
            }));
          }
          try {
            await session.checkpoints.remove(entry.id);
          } catch {
            cleanupFailed += 1;
          }
        } catch (error) {
          if (isAbort(error)) {
            break;
          }
          failed += 1;
          firstError ??= error;
        }
      }
      if (failed > 0) {
        await load(new AbortController().signal).catch(reportError);
      }
      if (mounted.current) {
        setState((current) => ({
          ...current,
          notice:
            deleted === 0
              ? undefined
              : deleted === 1 && entries.length === 1
                ? `Копия «${entries[0]?.name ?? ''}» удалена.`
                : `Удалено файлов: ${String(deleted)}.`,
          error:
            failed > 0
              ? `Не удалось удалить файлов: ${String(failed)}. ${errorMessage(firstError)}`
              : cleanupFailed > 0
                ? 'Копии удалены, но локальный прогресс очистить не удалось.'
                : undefined,
        }));
      }
    } catch (error) {
      reportError(error);
      // Telegram may have deleted some messages before an error. Refresh the
      // catalog so the UI reflects what remains and deletion can be retried.
      await load(new AbortController().signal).catch(reportError);
    } finally {
      await finish(controller);
    }
  }

  function showDeletionProgress(progress: string, remaining?: number): void {
    if (mounted.current) {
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
    const controller = begin();
    if (!controller) {
      return;
    }
    const progress = 'Проверяем документы для удаления…';
    showDeletionProgress(progress);
    let plan: StorageDeletionPlan | undefined;
    try {
      plan = await prepareStorageDeletion(
        scope,
        session.transport,
        session.checkpoints,
        controller.signal,
        (remaining) => {
          showDeletionProgress(progress, remaining);
        },
      );
    } catch (error) {
      if (mounted.current) {
        setState((current) => ({
          ...current,
          error: isAbort(error) ? undefined : errorMessage(error),
          notice: isAbort(error) ? 'Проверка остановлена.' : undefined,
        }));
      }
    } finally {
      await finish(controller);
    }
    if (plan && !controller.signal.aborted && mounted.current) {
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

  async function performStorageDeletion(): Promise<void> {
    const plan = state.deletionPlan;
    if (!plan) {
      return;
    }
    const controller = begin();
    if (!controller) {
      return;
    }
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
    let result: Awaited<ReturnType<StorageDeletionPlan['run']>> | undefined;
    let failure: unknown;
    try {
      result = await plan.run(
        controller.signal,
        (count) => {
          deleted = count;
          showProgress();
        },
        showProgress,
      );
    } catch (error) {
      failure = error;
    }
    try {
      if (mounted.current) {
        const signal = new AbortController().signal;
        await Promise.allSettled([load(signal), loadFolders(signal)]);
      }
      if (mounted.current) {
        const { messageIds, clearedCheckpoints, cleanupFailed } = result ?? {};
        const removed = new Set(messageIds);
        setState((current) => ({
          ...current,
          entries: current.entries.filter((entry) => !removed.has(entry.messageId)),
          folderCatalog: {
            ...current.folderCatalog,
            entries: current.folderCatalog.entries.filter((entry) => !removed.has(entry.messageId)),
          },
          notice: result
            ? `Удалено документов: ${String(result.deleted)}. Очищено записей прогресса: ${String(clearedCheckpoints)}.`
            : controller.signal.aborted || isAbort(failure)
              ? `Удаление остановлено. Подтверждено удаление документов: ${String(deleted)}. Запустите проверку снова для оставшихся.`
              : undefined,
          error: result
            ? cleanupFailed
              ? 'Документы удалены. Проверьте доступ к локальному прогрессу и повторите очистку записей.'
              : current.error
            : controller.signal.aborted || isAbort(failure)
              ? current.error
              : `Удаление прервано. Подтверждено удаление документов: ${String(deleted)}. ${errorMessage(failure)}`,
        }));
      }
    } finally {
      await finish(controller);
    }
  }

  return {
    state,
    refresh(): void {
      if (activeOperation.current) {
        return;
      }
      setState((current) => ({ ...current, loading: true, error: undefined }));
      load(new AbortController().signal).catch((error: unknown) => {
        reportError(error);
        setState((current) => ({ ...current, loading: false }));
      });
    },
    refreshFolders(): void {
      if (activeOperation.current || state.folderCatalog.loading) {
        return;
      }
      setState((current) => ({
        ...current,
        folderCatalog: { ...current.folderCatalog, loading: true, error: undefined },
      }));
      loadFolders(new AbortController().signal).catch(reportError);
    },
    upload(files): void {
      performUpload(files).catch(reportError);
    },
    chooseFolder(): void {
      performChooseFolder().catch(reportError);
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
      performFolderBackup().catch(reportError);
    },
    restoreFolder(entry): void {
      performFolderRestore(entry).catch(reportError);
    },
    restoreFolderFile(file): void {
      performRestore(file.backup, file).catch(reportError);
    },
    restore(entry): void {
      performRestore(entry).catch(reportError);
    },
    exportManifest(entry): void {
      performExport(entry).catch(reportError);
    },
    deleteBackups(entries): void {
      performDelete(entries).catch(reportError);
    },
    prepareDeletion(scope): void {
      prepareDeletion(scope).catch(reportError);
    },
    confirmDeletion(): void {
      performStorageDeletion().catch(reportError);
    },
    cancelDeletion(): void {
      setState((current) => ({ ...current, deletionPlan: undefined }));
    },
    forgetCheckpoint(id): void {
      if (activeOperation.current) {
        return;
      }
      session.checkpoints
        .remove(id)
        .then(() => load(new AbortController().signal))
        .catch(reportError);
    },
    pause(): void {
      activeOperation.current?.abort();
    },
    dismissMessage(): void {
      setState((current) => ({ ...current, error: undefined, notice: undefined }));
    },
  };
}
