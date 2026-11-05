'use client';

import { useEffect, useRef, useState } from 'react';

import { errorMessage } from '@/application/error-message';
import type { AppSession } from '@/application/session';
import { assertNotAborted, isAbort } from '@/domain/errors';
import type { Credentials } from '@/infrastructure/credentials';
import { loadCredentials, saveCredentials } from '@/infrastructure/credentials';
import type { TelegramGateway, TelegramProfile } from '@/infrastructure/telegram/session';

export type AuthStep = 'api' | 'phone' | 'code' | 'password';

interface SessionState {
  readonly session: AppSession | undefined;
  readonly authOpen: boolean;
  readonly step: AuthStep;
  readonly busy: boolean;
  readonly error: string | undefined;
}

export interface SessionController {
  readonly state: SessionState;
  readonly openAuth: () => void;
  readonly closeAuth: () => void;
  readonly connect: (credentials: Credentials) => void;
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
    busy: true,
    error: undefined,
  });
  const gateway = useRef<TelegramGateway | undefined>(undefined);
  const credentials = useRef<Credentials | undefined>(undefined);
  const phoneInfo = useRef<{ readonly phone: string; readonly hash: string } | undefined>(
    undefined,
  );
  const controller = useRef(new AbortController());
  const operation = useRef(false);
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
      error: undefined,
    }));
  }

  function run(task: () => Promise<void>): void {
    if (operation.current || state.busy) {
      return;
    }
    operation.current = true;
    setState((current) => ({ ...current, busy: true, error: undefined }));
    task()
      .catch(report)
      .finally(() => {
        operation.current = false;
        setState((current) => ({ ...current, busy: false }));
      })
      .catch(report);
  }

  return {
    state,
    openAuth(): void {
      if (operation.current || state.busy || state.session?.mode === 'telegram') {
        return;
      }
      setState((current) => ({ ...current, authOpen: true, error: undefined }));
    },
    closeAuth(): void {
      controller.current.abort();
      phoneInfo.current = undefined;
      if (state.session?.mode !== 'telegram') {
        gateway.current?.close().catch(report);
        gateway.current = undefined;
      }
      setState((current) => ({ ...current, authOpen: false, step: 'api', error: undefined }));
    },
    connect(input): void {
      run(async (): Promise<void> => {
        controller.current = new AbortController();
        const signal = controller.current.signal;
        await gateway.current?.close();
        gateway.current = undefined;
        const { openTelegramGateway } = await import('@/infrastructure/telegram/session');
        assertNotAborted(signal);
        const opened = await openTelegramGateway(input);
        if (signal.aborted) {
          await opened.close();
          return;
        }
        gateway.current = opened;
        credentials.current = input;
        const user = await opened.getProfile(signal);
        assertNotAborted(signal);
        if (user) {
          ready(user);
        } else {
          setState((current) => ({ ...current, step: 'phone' }));
        }
      });
    },
    sendCode(phone): void {
      run(async (): Promise<void> => {
        if (!gateway.current) {
          return;
        }
        const result = await gateway.current.sendCode(phone, controller.current.signal);
        if (result.type === 'ready') {
          ready(result.profile);
        } else {
          phoneInfo.current = { phone, hash: result.hash };
          setState((current) => ({ ...current, step: 'code' }));
        }
      });
    },
    signIn(code): void {
      run(async (): Promise<void> => {
        if (!gateway.current || !phoneInfo.current) {
          return;
        }
        const result = await gateway.current.signIn(
          phoneInfo.current.phone,
          phoneInfo.current.hash,
          code,
          controller.current.signal,
        );
        if (result.type === 'ready') {
          ready(result.profile);
        } else {
          setState((current) => ({ ...current, step: 'password' }));
        }
      });
    },
    checkPassword(password): void {
      run(async (): Promise<void> => {
        if (!gateway.current) {
          return;
        }
        ready(await gateway.current.checkPassword(password, controller.current.signal));
      });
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
