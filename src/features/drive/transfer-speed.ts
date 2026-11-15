import type { TransferProgress } from '@/domain/ports';

const WINDOW_MS = 2000;

interface SpeedSample {
  readonly time: number;
  readonly bytes: number;
}

export class TransferSpeed {
  private readonly samples: SpeedSample[] = [];
  private stage: TransferProgress['stage'] | undefined;
  private name: string | undefined;

  public update(progress: TransferProgress, now: number): void {
    if (progress.stage !== 'uploading' && progress.stage !== 'downloading') {
      this.reset();
      return;
    }
    const previous = this.samples.at(-1);
    if (
      this.stage !== progress.stage ||
      this.name !== progress.name ||
      (previous && progress.completedBytes < previous.bytes)
    ) {
      this.reset();
    }
    this.stage = progress.stage;
    this.name = progress.name;
    this.samples.push({ time: now, bytes: progress.completedBytes });
    this.prune(now);
  }

  public read(now: number): number | undefined {
    this.prune(now);
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (!first || !last || now <= first.time) {
      return undefined;
    }
    if (now - last.time >= WINDOW_MS) {
      return 0;
    }
    return ((last.bytes - first.bytes) * 1000) / (now - first.time);
  }

  public reset(): void {
    this.samples.length = 0;
    this.stage = undefined;
    this.name = undefined;
  }

  private prune(now: number): void {
    while (this.samples.length > 2) {
      const next = this.samples[1];
      if (!next || next.time > now - WINDOW_MS) {
        break;
      }
      this.samples.shift();
    }
  }
}
