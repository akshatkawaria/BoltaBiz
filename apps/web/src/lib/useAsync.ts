import { useCallback, useEffect, useState } from 'react';

type State<T> =
  | { status: 'loading'; data?: T; error?: undefined }
  | { status: 'success'; data: T; error?: undefined }
  | { status: 'error'; data?: T; error: unknown };

/**
 * Runs an async loader when `deps` change, aborting stale requests.
 * `reload()` re-runs it, keeping the previous data visible while loading.
 */
export function useAsync<T>(
  load: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
): State<T> & { reload: () => void } {
  const [state, setState] = useState<State<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(
      (data) => setState({ status: 'success', data }),
      (error: unknown) => {
        if (!controller.signal.aborted) setState((s) => ({ status: 'error', data: s.data, error }));
      },
    );
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- callers pass the loader's inputs as deps
  }, [...deps, attempt]);

  const reload = useCallback(() => {
    setState((s) => ({ status: 'loading', data: s.data }));
    setAttempt((n) => n + 1);
  }, []);

  return { ...state, reload };
}
