import { assertNotAborted, BackupError } from '@/domain/errors';
import type { CatalogEntry, Manifest, Part } from '@/domain/manifest';
import { metadataFromManifest, parseManifest } from '@/domain/manifest';
import type {
  BackupTransport,
  Checkpoint,
  CheckpointInspection,
  CheckpointStore,
  FindPartRequest,
  UploadPartRequest,
} from '@/domain/ports';
import { uploadBackup } from '@/domain/upload';

export class MemoryCheckpoints implements CheckpointStore {
  private readonly records = new Map<string, Checkpoint>();

  public list(accountId: string): Promise<readonly Checkpoint[]> {
    return Promise.resolve(
      [...this.records.values()].filter((item) => item.accountId === accountId),
    );
  }

  public async inspect(accountId: string): Promise<CheckpointInspection> {
    return { valid: await this.list(accountId), corrupt: [] };
  }

  public put(checkpoint: Checkpoint): Promise<void> {
    this.records.set(checkpoint.id, checkpoint);
    return Promise.resolve();
  }

  public remove(id: string): Promise<void> {
    this.records.delete(id);
    return Promise.resolve();
  }
}

interface DemoPart {
  readonly uploadId: string;
  readonly part: Part;
  readonly blob: Blob;
}

export class DemoTransport implements BackupTransport {
  public readonly accountId = 'demo';
  private nextMessageId = 1;
  private readonly parts = new Map<number, DemoPart>();
  private readonly backups = new Map<
    string,
    { readonly entry: CatalogEntry; readonly json: string }
  >();

  public listBackups(signal: AbortSignal): Promise<readonly CatalogEntry[]> {
    assertNotAborted(signal);
    return Promise.resolve([...this.backups.values()].map((item) => item.entry).reverse());
  }

  public findBackup(uploadId: string, signal: AbortSignal): Promise<CatalogEntry | undefined> {
    assertNotAborted(signal);
    return Promise.resolve(this.backups.get(uploadId)?.entry);
  }

  public uploadPart(request: UploadPartRequest): Promise<Part> {
    assertNotAborted(request.signal);
    const part: Part = {
      index: request.index,
      size: request.data.size,
      sha256: request.sha256,
      messageId: this.nextMessageId++,
    };
    this.parts.set(part.messageId, { part, uploadId: request.uploadId, blob: request.data });
    request.onProgress(request.data.size);
    return Promise.resolve(part);
  }

  public findPart(request: FindPartRequest): Promise<Part | undefined> {
    assertNotAborted(request.signal);
    return Promise.resolve(
      [...this.parts.values()].find(
        (item) =>
          item.uploadId === request.uploadId &&
          item.part.index === request.index &&
          item.part.sha256 === request.sha256 &&
          item.part.size === request.size,
      )?.part,
    );
  }

  public hasPart(part: Part, signal: AbortSignal): Promise<boolean> {
    assertNotAborted(signal);
    return Promise.resolve(this.parts.get(part.messageId)?.blob.size === part.size);
  }

  public commitBackup(manifest: Manifest, signal: AbortSignal): Promise<CatalogEntry> {
    assertNotAborted(signal);
    const existing = this.backups.get(manifest.id);
    if (existing) {
      return Promise.resolve(existing.entry);
    }
    const entry = { ...metadataFromManifest(manifest), messageId: this.nextMessageId++ };
    this.backups.set(manifest.id, { entry, json: JSON.stringify(manifest) });
    return Promise.resolve(entry);
  }

  public loadManifest(entry: CatalogEntry, signal: AbortSignal): Promise<Manifest> {
    assertNotAborted(signal);
    const backup = this.backups.get(entry.id);
    if (!backup) {
      throw new BackupError('INVALID_DATA', 'Не найдено описание копии.');
    }
    return Promise.resolve(parseManifest(backup.json));
  }

  public deleteBackup(entry: CatalogEntry, signal: AbortSignal): Promise<void> {
    assertNotAborted(signal);
    const backup = this.backups.get(entry.id);
    if (backup?.entry.messageId !== entry.messageId) {
      throw new BackupError('INVALID_DATA', 'Копия не найдена. Обновите список файлов.');
    }
    for (const part of parseManifest(backup.json).parts) {
      this.parts.delete(part.messageId);
    }
    this.backups.delete(entry.id);
    return Promise.resolve();
  }

  public async *downloadPart(part: Part, signal: AbortSignal): AsyncIterable<Uint8Array> {
    const data = this.parts.get(part.messageId);
    if (!data) {
      throw new BackupError('MISSING_PART', 'Часть файла не найдена.');
    }
    const reader = data.blob.stream().getReader();
    try {
      for (;;) {
        assertNotAborted(signal);
        const result = await reader.read();
        if (result.done) {
          break;
        }
        yield result.value;
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  }
}

export async function createDemo(): Promise<{
  readonly transport: BackupTransport;
  readonly checkpoints: CheckpointStore;
}> {
  const transport = new DemoTransport();
  const checkpoints = new MemoryCheckpoints();
  const files = [
    new File(
      [
        '# Добро пожаловать в Cloud TG\n\nЗагрузите свой файл и восстановите его.\n\nВ деморежиме данные остаются в памяти этой вкладки. Для реальных резервных копий подключите Telegram.\n',
      ],
      'Начните здесь.md',
      { type: 'text/markdown' },
    ),
    new File(
      [
        JSON.stringify(
          { project: 'Cloud TG', storage: 'Saved Messages', checksum: 'SHA-256', version: 1 },
          null,
          2,
        ),
      ],
      'Настройки проекта.json',
      { type: 'application/json' },
    ),
    new File(
      [
        'Идеи на выходные\n\n1. Разобрать фотографии\n2. Сохранить важные документы\n3. Проверить восстановление копии\n',
      ],
      'Личные заметки.txt',
      { type: 'text/plain' },
    ),
  ];
  for (const file of files) {
    await uploadBackup(file, transport, checkpoints, {
      signal: new AbortController().signal,
      onProgress() {
        /* No UI during seeding. */
      },
    });
  }
  return { transport, checkpoints };
}
