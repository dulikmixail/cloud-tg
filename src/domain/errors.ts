export type ErrorCode =
  | 'ABORTED'
  | 'ACCOUNT'
  | 'BROWSER'
  | 'CHECKSUM'
  | 'CONFLICT'
  | 'INVALID_DATA'
  | 'LIMIT'
  | 'MISSING_PART'
  | 'STORAGE';

export class BackupError extends Error {
  public constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BackupError';
  }
}

export function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new BackupError('ABORTED', 'Операция приостановлена.');
  }
}

export function isAbort(error: unknown): boolean {
  return (
    (error instanceof BackupError && error.code === 'ABORTED') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}
