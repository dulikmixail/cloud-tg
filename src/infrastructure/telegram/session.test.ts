import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openTelegramGateway } from './session';

const mocks = vi.hoisted(() => ({
  client: {
    destroy: vi.fn<() => Promise<void>>(),
    logOut: vi.fn<() => Promise<void>>(),
    sendCode: vi.fn(),
    signIn: vi.fn(),
    checkPassword: vi.fn(),
    withParams: vi.fn(),
  },
  clearCredentials: vi.fn<() => void>(),
  deleteDB: vi.fn<(name: string) => Promise<void>>(),
}));

vi.mock('@mtcute/web', () => ({
  TelegramClient: vi.fn(function createClient(): typeof mocks.client {
    return mocks.client;
  }),
  InputMedia: { document: vi.fn() },
  tl: { RpcError: { is: vi.fn(() => false) } },
}));

vi.mock('idb', () => ({ deleteDB: mocks.deleteDB, openDB: vi.fn() }));
vi.mock('@/infrastructure/credentials', () => ({ clearCredentials: mocks.clearCredentials }));

const credentials = { apiId: 1, apiHash: '0'.repeat(32) };
const profile = { id: 'test-account', name: 'Test account' };
let lockHeld = false;

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
} {
  let resolve: (() => void) | undefined;
  let reject: ((error: Error) => void) | undefined;
  const promise = new Promise<void>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  if (!resolve || !reject) {
    throw new Error('Promise callbacks were not initialized');
  }
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.client.destroy.mockResolvedValue(undefined);
  mocks.client.logOut.mockResolvedValue(undefined);
  mocks.client.withParams.mockReturnValue(mocks.client);
  mocks.deleteDB.mockResolvedValue(undefined);
  lockHeld = false;
  vi.stubGlobal('navigator', {
    locks: {
      async request(
        _name: string,
        _options: unknown,
        callback: (lock: object | null) => Promise<void>,
      ): Promise<void> {
        if (lockHeld) {
          await callback(null);
          return;
        }
        lockHeld = true;
        try {
          await callback({});
        } finally {
          lockHeld = false;
        }
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Telegram sign-in cancellation', () => {
  it.each(['sendCode', 'signIn', 'checkPassword'] as const)(
    'discards a late %s reply after cancellation',
    async (step) => {
      const reply = deferred();
      const response =
        step === 'sendCode' ? { phoneCodeHash: 'hash' } : { id: 1, displayName: 'Test account' };
      mocks.client[step].mockReturnValue(reply.promise.then(() => response));
      const gateway = await openTelegramGateway(credentials);
      const controller = new AbortController();
      const { signal } = controller;
      const steps: Record<typeof step, () => Promise<unknown>> = {
        sendCode: () => gateway.sendCode('phone', signal),
        signIn: () => gateway.signIn('phone', 'hash', 'code', signal),
        checkPassword: () => gateway.checkPassword('password', signal),
      };
      const attempt = steps[step]();
      controller.abort();
      reply.resolve();

      await expect(attempt).rejects.toMatchObject({ code: 'ABORTED' });
      await gateway.close();
    },
  );
});

describe('Telegram session shutdown', () => {
  it('makes concurrent close callers wait for the same client shutdown', async () => {
    const destruction = deferred();
    mocks.client.destroy.mockReturnValue(destruction.promise);
    const gateway = await openTelegramGateway(credentials);
    const first = gateway.close();
    let secondFinished = false;
    const second = gateway.close().then(() => {
      secondFinished = true;
    });
    await Promise.resolve();
    const finishedBeforeDestruction = secondFinished;
    destruction.resolve();
    await Promise.all([first, second]);

    expect(finishedBeforeDestruction).toBe(false);
    expect(mocks.client.destroy).toHaveBeenCalledTimes(1);
    expect(lockHeld).toBe(false);
  });

  it('reports a failed client shutdown to every concurrent close caller', async () => {
    const destruction = deferred();
    mocks.client.destroy.mockReturnValue(destruction.promise);
    const gateway = await openTelegramGateway(credentials);
    const closing = Promise.allSettled([gateway.close(), gateway.close()]);
    const error = new Error('client shutdown failed');
    destruction.reject(error);

    expect(await closing).toEqual([
      { status: 'rejected', reason: error },
      { status: 'rejected', reason: error },
    ]);
    expect(mocks.client.destroy).toHaveBeenCalledTimes(1);
    expect(lockHeld).toBe(false);
  });

  it('holds the session lock until the revoked session database has been deleted', async () => {
    const deletion = deferred();
    mocks.deleteDB.mockReturnValue(deletion.promise);
    const gateway = await openTelegramGateway(credentials);
    const logout = gateway.session(profile).logout();
    await vi.waitFor(() => {
      expect(mocks.deleteDB).toHaveBeenCalledWith('cloud-tg-telegram-v1');
    });
    const heldDuringDeletion = lockHeld;
    deletion.resolve();
    await logout;

    expect(heldDuringDeletion).toBe(true);
    expect(lockHeld).toBe(false);
  });

  it('waits for a pending logout before closing the client or releasing its lock', async () => {
    const revocation = deferred();
    mocks.client.logOut.mockReturnValue(revocation.promise);
    const gateway = await openTelegramGateway(credentials);
    const logout = gateway.session(profile).logout();
    const close = gateway.close();
    await Promise.resolve();
    const destroyedBeforeRevocation = mocks.client.destroy.mock.calls.length;
    revocation.resolve();
    await Promise.all([logout, close]);

    expect(destroyedBeforeRevocation).toBe(0);
    expect(mocks.client.destroy).toHaveBeenCalledTimes(1);
    expect(mocks.clearCredentials).toHaveBeenCalledTimes(1);
    expect(mocks.deleteDB).toHaveBeenCalledTimes(1);
    expect(lockHeld).toBe(false);
  });

  it('revokes and cleans up only once for simultaneous logout callers', async () => {
    const gateway = await openTelegramGateway(credentials);
    const session = gateway.session(profile);
    await Promise.all([session.logout(), session.logout()]);

    expect(mocks.client.logOut).toHaveBeenCalledTimes(1);
    expect(mocks.client.destroy).toHaveBeenCalledTimes(1);
    expect(mocks.clearCredentials).toHaveBeenCalledTimes(1);
    expect(mocks.deleteDB).toHaveBeenCalledTimes(1);
  });

  it('retains the session on failed revocation and permits a later logout retry', async () => {
    mocks.client.logOut.mockRejectedValueOnce(new Error('offline'));
    const gateway = await openTelegramGateway(credentials);
    const session = gateway.session(profile);
    await expect(session.logout()).rejects.toThrow('offline');

    expect(mocks.client.destroy).not.toHaveBeenCalled();
    expect(mocks.clearCredentials).not.toHaveBeenCalled();
    expect(mocks.deleteDB).not.toHaveBeenCalled();
    expect(lockHeld).toBe(true);

    await session.logout();
    expect(mocks.client.logOut).toHaveBeenCalledTimes(2);
    expect(mocks.client.destroy).toHaveBeenCalledTimes(1);
    expect(lockHeld).toBe(false);
  });

  it.each(['credentials', 'database'] as const)(
    'attempts both local cleanup steps and reports a %s cleanup failure',
    async (storage) => {
      if (storage === 'credentials') {
        mocks.clearCredentials.mockImplementation(() => {
          throw new Error('localStorage unavailable');
        });
      } else {
        mocks.deleteDB.mockRejectedValue(new Error('IndexedDB unavailable'));
      }
      const gateway = await openTelegramGateway(credentials);
      const logout = gateway.session(profile).logout();
      await expect(logout).rejects.toMatchObject({ code: 'STORAGE' });
      await expect(logout).rejects.toThrow('Сессия Telegram отозвана');

      expect(mocks.clearCredentials).toHaveBeenCalledTimes(1);
      expect(mocks.deleteDB).toHaveBeenCalledTimes(1);
      expect(lockHeld).toBe(false);
    },
  );

  it('waits for database cleanup even when clearing API credentials fails first', async () => {
    mocks.clearCredentials.mockImplementation(() => {
      throw new Error('localStorage unavailable');
    });
    const deletion = deferred();
    mocks.deleteDB.mockReturnValue(deletion.promise);
    const gateway = await openTelegramGateway(credentials);
    let finished = false;
    const logout = gateway
      .session(profile)
      .logout()
      .catch((error: unknown) => {
        finished = true;
        return error;
      });
    await vi.waitFor(() => {
      expect(mocks.deleteDB).toHaveBeenCalled();
    });
    const heldDuringDeletion = lockHeld;
    const finishedBeforeDeletion = finished;
    deletion.resolve();
    const error = await logout;

    expect(heldDuringDeletion).toBe(true);
    expect(finishedBeforeDeletion).toBe(false);
    expect(error).toMatchObject({ code: 'STORAGE' });
    expect(lockHeld).toBe(false);
  });

  it('does not claim to revoke a session through an already closed client', async () => {
    const gateway = await openTelegramGateway(credentials);
    await gateway.close();

    await expect(gateway.session(profile).logout()).rejects.toMatchObject({ code: 'ACCOUNT' });
    expect(mocks.client.logOut).not.toHaveBeenCalled();
    expect(mocks.clearCredentials).not.toHaveBeenCalled();
    expect(mocks.deleteDB).not.toHaveBeenCalled();
  });
});
