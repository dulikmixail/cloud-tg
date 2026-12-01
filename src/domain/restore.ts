import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

import { assertNotAborted, BackupError } from './errors';
import type { Manifest } from './manifest';
import type { BackupTransport, DownloadSink, TransferProgress } from './ports';

export async function restoreBackup(
  manifest: Pick<Manifest, 'name' | 'size' | 'parts'>,
  transport: BackupTransport,
  sink: DownloadSink,
  options: {
    readonly signal: AbortSignal;
    readonly onProgress: (progress: TransferProgress) => void;
    readonly expectedSha256?: string;
  },
): Promise<void> {
  const fileHash = options.expectedSha256 === undefined ? undefined : sha256.create();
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
        fileHash?.update(bytes);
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
    if (fileHash && bytesToHex(fileHash.digest()) !== options.expectedSha256) {
      throw new BackupError('CHECKSUM', 'SHA-256 файла не совпадает с манифестом папки.');
    }
    await sink.close();
  } catch (error) {
    try {
      await sink.abort();
    } catch {
      // The disk can disconnect during cleanup. Preserve the original restore error.
    }
    throw error;
  }
}
