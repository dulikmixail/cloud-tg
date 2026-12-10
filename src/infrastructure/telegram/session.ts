import type { User } from '@mtcute/web';
import { networkMiddlewares, TelegramClient, tl } from '@mtcute/web';
import { deleteDB } from 'idb';

import type { AppSession } from '@/application/session';
import { assertNotAborted, BackupError } from '@/domain/errors';
import { IndexedDbCheckpoints } from '@/infrastructure/checkpoints';
import type { Credentials } from '@/infrastructure/credentials';
import { clearCredentials } from '@/infrastructure/credentials';

import { TelegramTransport } from './transport';

const SESSION_DATABASE = 'cloud-tg-telegram-v1';

export interface TelegramProfile {
  readonly id: string;
  readonly name: string;
}

export type CodeResult =
  | { readonly type: 'code'; readonly hash: string }
  | { readonly type: 'ready'; readonly profile: TelegramProfile };
export type SignInResult =
  { readonly type: 'password' } | { readonly type: 'ready'; readonly profile: TelegramProfile };

function profile(user: User): TelegramProfile {
  return { id: String(user.id), name: user.displayName };
}

async function requestSignInStep<T>(signal: AbortSignal, send: () => Promise<T>): Promise<T> {
  assertNotAborted(signal);
  try {
    return await send();
  } finally {
    // Closing the dialog takes precedence over a late reply, including a request for 2FA.
    assertNotAborted(signal);
  }
}

async function lockSession(): Promise<() => Promise<void>> {
  if (!('locks' in navigator)) {
    throw new BackupError(
      'BROWSER',
      'Нужен современный браузер с Web Locks и безопасное соединение HTTPS.',
    );
  }
  return new Promise((resolve, reject) => {
    const request: Promise<void> = navigator.locks.request(
      'cloud-tg-telegram-session',
      { ifAvailable: true },
      (lock) => {
        if (!lock) {
          throw new BackupError(
            'CONFLICT',
            'Cloud TG уже подключён в другой вкладке. Закройте её и повторите.',
          );
        }
        return new Promise<void>((release) => {
          resolve(() => {
            release();
            return request;
          });
        });
      },
    );
    request.catch(reject);
  });
}

export class TelegramGateway {
  private closing: Promise<void> | undefined;
  private loggingOut: Promise<void> | undefined;

  public constructor(
    private readonly client: TelegramClient,
    private readonly releaseLock: () => Promise<void>,
  ) {}

  public async getProfile(
    signal: AbortSignal = AbortSignal.timeout(30_000),
  ): Promise<TelegramProfile | undefined> {
    try {
      return profile(await this.client.withParams({ abortSignal: signal }).getMe());
    } catch (error) {
      if (tl.RpcError.is(error, 'AUTH_KEY_UNREGISTERED')) {
        return undefined;
      }
      throw error;
    }
  }

  public async sendCode(phone: string, signal: AbortSignal): Promise<CodeResult> {
    const result = await requestSignInStep(signal, () =>
      this.client.sendCode({ phone, abortSignal: signal }),
    );
    if ('phoneCodeHash' in result) {
      return { type: 'code', hash: result.phoneCodeHash };
    }
    return { type: 'ready', profile: profile(result) };
  }

  public async signIn(
    phone: string,
    hash: string,
    code: string,
    signal: AbortSignal,
  ): Promise<SignInResult> {
    return this.requestSignIn(signal, () =>
      this.client.signIn({ phone, phoneCodeHash: hash, phoneCode: code, abortSignal: signal }),
    );
  }

  public async signInQr(
    onUrlUpdated: (url: string, expires: Date) => void,
    onQrScanned: () => void,
    signal: AbortSignal,
  ): Promise<SignInResult> {
    return this.requestSignIn(signal, () =>
      this.client.signInQr({
        onUrlUpdated,
        onQrScanned,
        abortSignal: signal,
      }),
    );
  }

  private async requestSignIn(
    signal: AbortSignal,
    send: () => Promise<User>,
  ): Promise<SignInResult> {
    try {
      const user = await requestSignInStep(signal, send);
      return { type: 'ready', profile: profile(user) };
    } catch (error) {
      if (tl.RpcError.is(error, 'SESSION_PASSWORD_NEEDED')) {
        return { type: 'password' };
      }
      throw error;
    }
  }

  public async checkPassword(password: string, signal: AbortSignal): Promise<TelegramProfile> {
    const user = await requestSignInStep(signal, () =>
      this.client.checkPassword({ password, abortSignal: signal }),
    );
    return profile(user);
  }

  public close(): Promise<void> {
    if (this.loggingOut) {
      return this.loggingOut;
    }
    this.closing ??= this.shutdown(false);
    return this.closing;
  }

  private async shutdown(clearLocalSession: boolean): Promise<void> {
    try {
      await this.client.destroy();
      if (clearLocalSession) {
        const cleanup = await Promise.allSettled([
          Promise.resolve().then(clearCredentials),
          Promise.resolve().then(async (): Promise<void> => {
            await deleteDB(SESSION_DATABASE);
          }),
        ]);
        if (cleanup.some((result) => result.status === 'rejected')) {
          throw new BackupError(
            'STORAGE',
            'Сессия Telegram отозвана, но локальные данные не удалось полностью удалить. Очистите данные Cloud TG в браузере.',
          );
        }
      }
    } finally {
      await this.releaseLock();
    }
  }

  private logout(): Promise<void> {
    if (this.loggingOut) {
      return this.loggingOut;
    }
    if (this.closing) {
      return Promise.reject(
        new BackupError(
          'ACCOUNT',
          'Клиент Telegram уже закрыт. При необходимости отзовите сессию в Telegram: Настройки → Устройства.',
        ),
      );
    }
    this.loggingOut = this.revokeAndClose().catch((error: unknown) => {
      if (!this.closing) {
        this.loggingOut = undefined;
      }
      throw error;
    });
    return this.loggingOut;
  }

  private async revokeAndClose(): Promise<void> {
    // Keep the session and credentials if Telegram could not revoke authorization.
    await this.client.logOut();
    this.closing = this.shutdown(true);
    await this.closing;
  }

  public session(user: TelegramProfile): AppSession {
    return {
      mode: 'telegram',
      displayName: user.name,
      transport: new TelegramTransport(this.client, user.id),
      checkpoints: new IndexedDbCheckpoints(),
      logout: async (): Promise<void> => {
        await this.logout();
      },
    };
  }
}

export async function openTelegramGateway(credentials: Credentials): Promise<TelegramGateway> {
  const release = await lockSession();
  try {
    const client = new TelegramClient({
      apiId: credentials.apiId,
      apiHash: credentials.apiHash,
      storage: SESSION_DATABASE,
      logLevel: 0,
      updates: false,
      network: {
        middlewares: networkMiddlewares.basic({
          floodWaiter: { maxWait: 0, maxRetries: 3 },
          internalErrors: { maxRetries: 3 },
        }),
      },
      initConnectionOptions: {
        deviceModel: 'Cloud TG Web',
        appVersion: '0.1.0',
        langCode: 'ru',
        systemLangCode: 'ru',
      },
    });
    // Keep the original client so destroy() has access to the SDK's private fields.
    return new TelegramGateway(client, release);
  } catch (error) {
    await release();
    throw error;
  }
}
