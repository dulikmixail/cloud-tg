import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

import { assertNotAborted, BackupError } from './errors';
import type { Manifest } from './manifest';
import type { BackupTransport, DownloadSink, TransferProgress } from './ports';

export async function restoreBackup(
  manifest: Manifest,
  transport: BackupTransport,
  sink: DownloadSink,
  options: {
    readonly signal: AbortSignal;
    readonly onProgress: (progress: TransferProgress) => void;
  },
): Promise<void> {
  let completedBytes = 0;
  try {
    for (const part of manifest.parts) {
      assertNotAborted(options.signal);
      const hash = sha256.create();
      let received = 0;
      options.onProgress({
        stage: 'downloading',
        name: manifest.name,
        completedBytes,
        totalBytes: manifest.size,
        part: part.index + 1,
        partCount: manifest.parts.length,
      });
      for await (const bytes of transport.downloadPart(part, options.signal)) {
        assertNotAborted(options.signal);
        received += bytes.byteLength;
        if (received > part.size) {
          throw new BackupError('INVALID_DATA', 'Размер части превышает указанный в описании.');
        }
        hash.update(bytes);
        await sink.write(bytes);
        options.onProgress({
          stage: 'downloading',
          name: manifest.name,
          completedBytes: completedBytes + received,
          totalBytes: manifest.size,
          part: part.index + 1,
          partCount: manifest.parts.length,
        });
      }
      if (received !== part.size || bytesToHex(hash.digest()) !== part.sha256) {
        throw new BackupError(
          'CHECKSUM',
          'Проверка SHA-256 не пройдена. Повреждённая копия не сохранена.',
        );
      }
      completedBytes += received;
    }
    assertNotAborted(options.signal);
    if (completedBytes !== manifest.size) {
      throw new BackupError('INVALID_DATA', 'Не совпадает итоговый размер резервной копии.');
    }
    await sink.close();
  } catch (error) {
    await sink.abort();
    throw error;
  }
}
