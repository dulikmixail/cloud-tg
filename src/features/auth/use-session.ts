'use client';

import { useEffect, useRef, useState } from 'react';

import { errorMessage } from '@/application/error-message';
import type { AppSession } from '@/application/session';
import { assertNotAborted, isAbort } from '@/domain/errors';
import type { Credentials } from '@/infrastructure/credentials';
import {
  loadConfiguredCredentials,
  loadCredentials,
  saveCredentials,
} from '@/infrastructure/credentials';
import type { TelegramGateway, TelegramProfile } from '@/infrastructure/telegram/session';

type AuthMethod = 'qr' | 'phone';
type AuthStep = 'api' | AuthMethod | 'code' | 'password';
type QrCode = { readonly url: string } | 'scanned' | undefined;

interface SessionState {
  readonly session: AppSession | undefined;
  readonly authOpen: boolean;
  readonly step: AuthStep;
  readonly qrCode: QrCode;
  readonly busy: boolean;
  readonly error: string | undefined;
}

export interface SessionController {
  readonly state: SessionState;
  readonly openAuth: () => void;
  readonly closeAuth: () => void;
  readonly connect: (credentials: Credentials) => void;
  readonly switchAuthMethod: (method: AuthMethod) => void;
  readonly editCredentials: () => void;
  readonly sendCode: (phone: string) => void;
  readonly signIn: (code: string) => void;
  readonly checkPassword: (password: string) => void;
  readonly demo: () => void;
  readonly logout: () => void;
}

interface RestoredSession {
  readonly gateway: TelegramGateway;
  readonly user: TelegramProfile;
  readonly credentials: Credentials;
}

async function restoreSession(): Promise<RestoredSession | undefined> {
  const credentials = loadCredentials();
  if (!credentials) {
    return undefined;
  }
  const { openTelegramGateway } = await import('@/infrastructure/telegram/session');
  const gateway = await openTelegramGateway(credentials);
  try {
    const user = await gateway.getProfile();
    if (user) {
      return { gateway, user, credentials };
    }
    await gateway.close();
    return undefined;
  } catch (error) {
    await gateway.close();
    throw error;
  }
}

export function useSession(): SessionController {
  const [state, setState] = useState<SessionState>({
    session: undefined,
    authOpen: false,
    step: 'api',
    qrCode: undefined,
    busy: true,
    error: undefined,
  });
  const gateway = useRef<TelegramGateway | undefined>(undefined);
  const credentials = useRef<Credentials | undefined>(undefined);
  const phoneInfo = useRef<{ readonly phone: string; readonly hash: string } | undefined>(
    undefined,
  );
  const controller = useRef(new AbortController());
  const operation = useRef<Promise<void> | undefined>(undefined);
  const gatewayClosing = useRef<Promise<void> | undefined>(undefined);
  // Reuse the same bootstrap promise across Strict Mode's effect replay.
  const bootstrap = useRef<Promise<RestoredSession | undefined> | undefined>(undefined);

  useEffect(() => {
    let active = true;
    bootstrap.current ??= restoreSession();
    bootstrap.current
      .then((restored) => {
        if (!active) {
          return;
        }
        if (!restored) {
          setState((current) => ({ ...current, busy: false }));
          return;
        }
        gateway.current = restored.gateway;
        credentials.current = restored.credentials;
        setState((current) => ({
          ...current,
          busy: false,
          session: restored.gateway.session(restored.user),
        }));
      })
      .catch((error: unknown) => {
        if (active) {
          setState((current) => ({ ...current, busy: false, error: errorMessage(error) }));
        }
      });
    return (): void => {
      active = false;
    };
  }, []);

  function report(error: unknown): void {
    if (!isAbort(error)) {
      setState((current) => ({ ...current, error: errorMessage(error) }));
    }
  }

  function ready(user: TelegramProfile): void {
    const currentGateway = gateway.current;
    const currentCredentials = credentials.current;
    if (!currentGateway || !currentCredentials) {
      return;
    }
    saveCredentials(currentCredentials);
    phoneInfo.current = undefined;
    const session = currentGateway.session(user);
    setState((current) => ({
      ...current,
      session,
      authOpen: false,
      qrCode: undefined,
      error: undefined,
    }));
  }

  function startOperation(task: () => Promise<void>, signal?: AbortSignal): void {
    setState((current) => ({ ...current, busy: true, error: undefined }));
    const pending = task()
      .catch((error: unknown) => {
        if (!signal?.aborted) {
          report(error);
        }
      })
      .finally(() => {
        if (operation.current === pending) {
          operation.current = undefined;
          setState((current) => ({ ...current, busy: false }));
        }
      });
    operation.current = pending;
  }

  function run(task: () => Promise<void>, signal?: AbortSignal): void {
    if (!operation.current && !state.busy) {
      startOperation(task, signal);
    }
  }

  function cancelAuthAttempt(): void {
    controller.current.abort();
    phoneInfo.current = undefined;
    if (gateway.current) {
      gatewayClosing.current = gateway.current.close().catch(report);
      gateway.current = undefined;
    }
  }

  async function signInWithQr(opened: TelegramGateway, signal: AbortSignal): Promise<void> {
    let expiration: ReturnType<typeof setTimeout> | undefined;
    function publish(qrCode: QrCode): void {
      if (!signal.aborted) {
        setState((current) => ({ ...current, qrCode }));
      }
    }

    try {
      const result = await opened.signInQr(
        (url, expires) => {
          if (signal.aborted) {
            return;
          }
          clearTimeout(expiration);
          const remaining = expires.getTime() - Date.now();
          if (remaining > 0) {
            publish({ url });
            expiration = setTimeout(() => {
              publish(undefined);
            }, remaining);
          } else {
            publish(undefined);
          }
        },
        () => {
          clearTimeout(expiration);
          publish('scanned');
        },
        signal,
      );
      assertNotAborted(signal);
      if (result.type === 'ready') {
        ready(result.profile);
      } else {
        setState((current) => ({ ...current, step: 'password' }));
      }
    } finally {
      clearTimeout(expiration);
      publish(undefined);
    }
  }

  function startAuth(input: Credentials, method: AuthMethod): void {
    const previous = operation.current;
    cancelAuthAttempt();
    const closing = gatewayClosing.current;
    controller.current = new AbortController();
    const { signal } = controller.current;
    credentials.current = input;
    setState((current) => ({ ...current, authOpen: true, step: method, qrCode: undefined }));
    startOperation(async (): Promise<void> => {
      // An aborted QR attempt must release the IndexedDB session lock before the next method opens.
      await previous;
      await closing;
      assertNotAborted(signal);
      const { openTelegramGateway } = await import('@/infrastructure/telegram/session');
      assertNotAborted(signal);
      const opened = await openTelegramGateway(input).catch((error: unknown) => {
        if (method === 'phone' && !signal.aborted) {
          setState((current) => ({ ...current, step: 'qr' }));
        }
        throw error;
      });
      if (signal.aborted) {
        await opened.close();
        return;
      }
      gateway.current = opened;
      const user = await opened.getProfile(AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
      assertNotAborted(signal);
      if (user) {
        ready(user);
      } else if (method === 'qr') {
        await signInWithQr(opened, signal);
      }
    }, signal);
  }

  return {
    state,
    openAuth(): void {
      if (operation.current || state.busy || state.session?.mode === 'telegram') {
        return;
      }
      const input = loadCredentials() ?? loadConfiguredCredentials();
      if (input) {
        startAuth(input, 'qr');
      } else {
        setState((current) => ({ ...current, authOpen: true, step: 'api', error: undefined }));
      }
    },
    closeAuth(): void {
      if (state.session?.mode !== 'telegram') {
        cancelAuthAttempt();
      }
      setState((current) => ({
        ...current,
        authOpen: false,
        step: 'api',
        qrCode: undefined,
        error: undefined,
      }));
    },
    connect(input): void {
      if (!operation.current && !state.busy) {
        startAuth(input, 'qr');
      }
    },
    switchAuthMethod(method): void {
      if (credentials.current) {
        startAuth(credentials.current, method);
      }
    },
    editCredentials(): void {
      cancelAuthAttempt();
      setState((current) => ({ ...current, step: 'api', qrCode: undefined, error: undefined }));
    },
    sendCode(phone): void {
      const { signal } = controller.current;
      run(async (): Promise<void> => {
        if (!gateway.current) {
          return;
        }
        const result = await gateway.current.sendCode(phone, signal);
        if (result.type === 'ready') {
          ready(result.profile);
        } else {
          phoneInfo.current = { phone, hash: result.hash };
          setState((current) => ({ ...current, step: 'code' }));
        }
      }, signal);
    },
    signIn(code): void {
      const { signal } = controller.current;
      run(async (): Promise<void> => {
        if (!gateway.current || !phoneInfo.current) {
          return;
        }
        const result = await gateway.current.signIn(
          phoneInfo.current.phone,
          phoneInfo.current.hash,
          code,
          signal,
        );
        if (result.type === 'ready') {
          ready(result.profile);
        } else {
          setState((current) => ({ ...current, step: 'password' }));
        }
      }, signal);
    },
    checkPassword(password): void {
      const { signal } = controller.current;
      run(async (): Promise<void> => {
        if (!gateway.current) {
          return;
        }
        ready(await gateway.current.checkPassword(password, signal));
      }, signal);
    },
    demo(): void {
      run(async (): Promise<void> => {
        const { createDemo } = await import('@/infrastructure/demo');
        const demo = await createDemo();
        setState((current) => ({
          ...current,
          session: {
            mode: 'demo',
            displayName: 'Демо-пространство',
            ...demo,
            logout: (): Promise<void> => Promise.resolve(),
          },
        }));
      });
    },
    logout(): void {
      run(async (): Promise<void> => {
        await state.session?.logout();
        gateway.current = undefined;
        credentials.current = undefined;
        setState((current) => ({ ...current, session: undefined, step: 'api' }));
      });
    },
  };
}
