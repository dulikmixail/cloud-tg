'use client';

import type { JSX } from 'react';

import { AuthDialog } from './auth/auth-dialog';
import { useSession } from './auth/use-session';
import { Welcome } from './drive/welcome';
import { Workspace } from './drive/workspace';

export function CloudApp(): JSX.Element {
  const auth = useSession();
  const { session, authOpen, error, busy } = auth.state;
  return (
    <>
      {session ? (
        <Workspace
          key={session.transport.accountId}
          session={session}
          onConnect={auth.openAuth}
          onLogout={auth.logout}
          sessionBusy={busy}
        />
      ) : (
        <Welcome
          onConnect={auth.openAuth}
          onDemo={auth.demo}
          busy={busy}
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
