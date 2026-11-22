'use client';

import type { JSX } from 'react';
import { useEffect, useState } from 'react';

import type { BrowserCapabilities } from '@/infrastructure/browser-capabilities';
import { checkBrowserCapabilities } from '@/infrastructure/browser-capabilities';

import { AuthDialog } from './auth/auth-dialog';
import { useSession } from './auth/use-session';
import { Welcome } from './drive/welcome';
import { Workspace } from './drive/workspace';

export function CloudApp(): JSX.Element {
  const auth = useSession();
  const { session, authOpen, error, busy } = auth.state;
  const [capabilities, setCapabilities] = useState<BrowserCapabilities | undefined>();
  useEffect(() => {
    let active = true;
    void checkBrowserCapabilities()
      .then((result) => {
        if (active) {
          setCapabilities(result);
        }
      })
      .catch(() => {
        if (active) {
          setCapabilities({
            secureContext: false,
            webCrypto: false,
            webLocks: false,
            indexedDB: false,
            streamingSave: false,
            directoryPicker: false,
          });
        }
      });
    return (): void => {
      active = false;
    };
  }, []);
  return (
    <>
      {session ? (
        <Workspace
          key={session.transport.accountId}
          session={session}
          onConnect={auth.openAuth}
          onLogout={auth.logout}
          sessionBusy={busy}
          capabilities={capabilities}
        />
      ) : (
        <Welcome
          onConnect={auth.openAuth}
          onDemo={auth.demo}
          busy={busy}
          capabilities={capabilities}
          {...(error ? { error } : {})}
        />
      )}
      {session && error && !authOpen && (
        <div className="session-error" role="alert">
          {error}
        </div>
      )}
      {authOpen && <AuthDialog auth={auth} />}
    </>
  );
}
