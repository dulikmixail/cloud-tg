import { useEffect, useRef, useState } from 'react';

import type { FolderBackupProgress } from '@/domain/folder-backup';
import type { FolderRestoreProgress } from '@/domain/folder-restore';
import type { TransferProgress } from '@/domain/ports';

import { TransferSpeed } from './transfer-speed';

export interface TransferProgressState {
  readonly progress: TransferProgress | undefined;
  readonly bytesPerSecond: number | undefined;
  readonly folderProgress: FolderBackupProgress | undefined;
  readonly folderRestoreProgress: FolderRestoreProgress | 'loading' | undefined;
}

type FolderActivity =
  | { readonly folderProgress: FolderBackupProgress }
  | { readonly folderRestoreProgress: FolderRestoreProgress | 'loading' };

const idle: TransferProgressState = {
  progress: undefined,
  bytesPerSecond: undefined,
  folderProgress: undefined,
  folderRestoreProgress: undefined,
};

interface TransferReporter {
  readonly state: TransferProgressState;
  readonly reportFile: (progress: TransferProgress) => void;
  readonly reportFolder: (activity: FolderActivity) => void;
  readonly reset: () => void;
}

export function useTransferProgress(transferring: boolean): TransferReporter {
  const [state, setState] = useState(idle);
  const speed = useRef(new TransferSpeed());
  const lastReport = useRef<{ progress: TransferProgress; time: number }>(undefined);

  useEffect(() => {
    if (!transferring) {
      return;
    }
    const timer = window.setInterval(() => {
      const bytesPerSecond = speed.current.read(performance.now());
      setState((current) =>
        current.bytesPerSecond === bytesPerSecond ? current : { ...current, bytesPerSecond },
      );
    }, 500);
    return (): void => {
      window.clearInterval(timer);
    };
  }, [transferring]);

  function resetSamples(): void {
    speed.current.reset();
    lastReport.current = undefined;
  }

  return {
    state,
    reportFile(progress): void {
      const now = performance.now();
      speed.current.update(progress, now);
      const previous = lastReport.current;
      if (
        previous?.progress.stage === progress.stage &&
        previous.progress.name === progress.name &&
        previous.progress.part === progress.part &&
        now - previous.time < 100 &&
        progress.completedBytes < progress.totalBytes
      ) {
        return;
      }
      lastReport.current = { progress, time: now };
      setState((current) => ({
        ...current,
        progress,
        bytesPerSecond:
          current.progress?.stage === progress.stage && current.progress.name === progress.name
            ? current.bytesPerSecond
            : undefined,
      }));
    },
    reportFolder(activity): void {
      resetSamples();
      setState({ ...idle, ...activity });
    },
    reset(): void {
      resetSamples();
      setState(idle);
    },
  };
}
