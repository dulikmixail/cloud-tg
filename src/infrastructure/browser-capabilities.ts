import { deleteDB, openDB } from 'idb';

export interface BrowserCapabilities {
  readonly secureContext: boolean;
  readonly webCrypto: boolean;
  readonly webLocks: boolean;
  readonly indexedDB: boolean;
  readonly streamingSave: boolean;
  readonly directoryPicker: boolean;
}

export async function probeIndexedDB(): Promise<boolean> {
  if (!('indexedDB' in globalThis)) {
    return false;
  }
  const name = `cloud-tg-browser-check-${String(Date.now())}-${String(Math.random())}`;
  try {
    const database = await openDB(name, 1, {
      upgrade(db) {
        db.createObjectStore('probe');
      },
    });
    try {
      await database.put('probe', 1, 'test');
      return (await database.get('probe', 'test')) === 1;
    } finally {
      database.close();
    }
  } catch {
    return false;
  } finally {
    await deleteDB(name).catch(() => undefined);
  }
}

export async function checkBrowserCapabilities(): Promise<BrowserCapabilities> {
  const secureContext =
    window.isSecureContext &&
    (window.location.protocol === 'https:' ||
      ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname));
  const browserCrypto = Reflect.get(globalThis, 'crypto') as
    { readonly subtle?: SubtleCrypto; readonly randomUUID?: () => string } | undefined;
  const webCrypto =
    typeof browserCrypto?.subtle?.digest === 'function' &&
    typeof browserCrypto.randomUUID === 'function';
  const webLocks = 'locks' in navigator && typeof navigator.locks.request === 'function';
  const streamingSave = typeof window.showSaveFilePicker === 'function';
  const directoryPicker = typeof window.showDirectoryPicker === 'function';
  const indexedDB = await probeIndexedDB();
  return { secureContext, webCrypto, webLocks, indexedDB, streamingSave, directoryPicker };
}
