import type { DownloadSink } from './ports';

export class RecordingSink implements DownloadSink {
  public readonly buffers: Array<Uint8Array<ArrayBuffer>> = [];
  public closed = false;
  public aborted = false;

  public write(bytes: Uint8Array): Promise<void> {
    this.buffers.push(new Uint8Array(bytes));
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }

  public abort(): Promise<void> {
    this.aborted = true;
    this.buffers.length = 0;
    return Promise.resolve();
  }

  public async text(): Promise<string> {
    return new Blob(this.buffers).text();
  }
}

export function signal(): AbortSignal {
  return new AbortController().signal;
}
export function noProgress(): void {
  /* Domain tests do not render progress. */
}
