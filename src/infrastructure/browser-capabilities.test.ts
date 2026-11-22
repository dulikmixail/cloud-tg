import 'fake-indexeddb/auto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { checkBrowserCapabilities, probeIndexedDB } from './browser-capabilities';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('browser capability check', () => {
  it('verifies IndexedDB can write and read, not just that the API exists', async () => {
    expect(await probeIndexedDB()).toBe(true);
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(await probeIndexedDB()).toBe(false);
  });

  it('reports the save method and required APIs', async () => {
    vi.stubGlobal('window', {
      isSecureContext: true,
      location: { protocol: 'https:', hostname: 'example.com' },
      showSaveFilePicker: vi.fn(),
      showDirectoryPicker: vi.fn(),
    });
    vi.stubGlobal('navigator', { locks: { request: vi.fn() } });
    expect(await checkBrowserCapabilities()).toEqual({
      secureContext: true,
      webCrypto: true,
      webLocks: true,
      indexedDB: true,
      streamingSave: true,
      directoryPicker: true,
    });

    vi.stubGlobal('window', {
      isSecureContext: false,
      location: { protocol: 'http:', hostname: 'example.com' },
    });
    vi.stubGlobal('navigator', {});
    expect(await checkBrowserCapabilities()).toMatchObject({
      secureContext: false,
      webLocks: false,
      streamingSave: false,
      directoryPicker: false,
    });

    vi.stubGlobal('window', {
      isSecureContext: true,
      location: { protocol: 'http:', hostname: 'example.com' },
    });
    expect(await checkBrowserCapabilities()).toMatchObject({ secureContext: false });
  });
});
