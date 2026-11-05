import type { User } from '@mtcute/web';
import { TelegramClient, tl } from '@mtcute/web';
import { deleteDB } from 'idb';

import type { AppSession } from '@/application/session';
import { BackupError } from '@/domain/errors';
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

async function lockSession(): Promise<() => void> {
  if (!('locks' in navigator)) {
    throw new BackupError(
      'BROWSER',
      'Нужен современный браузер с Web Locks и безопасное соединение HTTPS.',
    );
  }
  return new Promise((resolve, reject) => {
    navigator.locks
      .request('cloud-tg-telegram-session', { ifAvailable: true }, async (lock) => {
        if (!lock) {
          reject(
            new BackupError(
              'CONFLICT',
              'Cloud TG уже подключён в другой вкладке. Закройте её и повторите.',
            ),
          );
          return;
        }
        await new Promise<void>((release) => {
          resolve(release);
        });
      })
      .catch(reject);
  });
}

export class TelegramGateway {
  private closed = false;

  public constructor(
    private readonly client: TelegramClient,
    private readonly releaseLock: () => void,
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
    const result = await this.client.sendCode({ phone, abortSignal: signal });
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
    try {
      const user = await this.client.signIn({
        phone,
        phoneCodeHash: hash,
        phoneCode: code,
        abortSignal: signal,
      });
      return { type: 'ready', profile: profile(user) };
    } catch (error) {
      if (tl.RpcError.is(error, 'SESSION_PASSWORD_NEEDED')) {
        return { type: 'password' };
      }
      throw error;
    }
  }

  public async checkPassword(password: string, signal: AbortSignal): Promise<TelegramProfile> {
    return profile(await this.client.checkPassword({ password, abortSignal: signal }));
  }

  public async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    try {
      await this.client.destroy();
    } finally {
      this.releaseLock();
    }
  }

  private async logout(): Promise<void> {
    // Keep the session and credentials if Telegram could not revoke authorization.
    await this.client.logOut();
    await this.close();
    clearCredentials();
    await deleteDB(SESSION_DATABASE);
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
      initConnectionOptions: {
        deviceModel: 'Cloud TG Web',
        appVersion: '0.1.0',
        langCode: 'ru',
        systemLangCode: 'ru',
      },
    });
    return new TelegramGateway(
      client.withParams({ floodSleepThreshold: 0, maxRetryCount: 3 }),
      release,
    );
  } catch (error) {
    release();
    throw error;
  }
}
