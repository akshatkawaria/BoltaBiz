import { createContext, use, useCallback, useEffect, useState, type ReactNode } from 'react';
import { ApiClientError } from '../api/client';
import { get, post } from '../api/http';
import type { Session } from '../api/types';

type SessionContextValue = {
  session: Session;
  logout: () => Promise<void>;
};

const SessionContext = createContext<SessionContextValue | null>(null);

type State =
  | { kind: 'loading' }
  | { kind: 'anonymous' }
  | { kind: 'signedIn'; session: Session }
  | { kind: 'error'; error: unknown };

/** Loads the current session (cookie-based); renders `login` when there is none. */
export function SessionGate({
  children,
  login,
  loading,
  error,
}: {
  children: ReactNode;
  login: (onLoggedIn: (s: Session) => void) => ReactNode;
  loading: ReactNode;
  error: (retry: () => void, e: unknown) => ReactNode;
}) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    get<Session>('/auth/me', controller.signal).then(
      (res) => setState({ kind: 'signedIn', session: res.data }),
      (e: unknown) => {
        if (controller.signal.aborted) return;
        setState(
          e instanceof ApiClientError && e.status === 401
            ? { kind: 'anonymous' }
            : { kind: 'error', error: e },
        );
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const logout = useCallback(async () => {
    await post('/auth/logout').catch(() => undefined);
    setState({ kind: 'anonymous' });
  }, []);

  if (state.kind === 'loading') return loading;
  if (state.kind === 'error') return error(() => setAttempt((n) => n + 1), state.error);
  if (state.kind === 'anonymous')
    return login((session) => setState({ kind: 'signedIn', session }));
  return <SessionContext value={{ session: state.session, logout }}>{children}</SessionContext>;
}

export function useSession(): SessionContextValue {
  const value = use(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionGate>');
  return value;
}
