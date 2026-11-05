import type { BackupTransport, CheckpointStore } from '@/domain/ports';

export interface AppSession {
  readonly mode: 'telegram' | 'demo';
  readonly displayName: string;
  readonly transport: BackupTransport;
  readonly checkpoints: CheckpointStore;
  logout(): Promise<void>;
}
