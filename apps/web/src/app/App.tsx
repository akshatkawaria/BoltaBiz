import { healthSchema, type Health } from '@boltabiz/shared';
import { useEffect, useState } from 'react';
import { apiRequest } from '../api/client';
import { useI18n } from '../lib/i18n/useI18n';

type HealthState = { kind: 'loading' } | { kind: 'ok'; health: Health } | { kind: 'unreachable' };

export function App() {
  const { t, toggle } = useI18n();
  const [state, setState] = useState<HealthState>({ kind: 'loading' });

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest('/health', healthSchema, { signal: controller.signal }).then(
      (health) => setState({ kind: 'ok', health }),
      () => {
        if (!controller.signal.aborted) setState({ kind: 'unreachable' });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const retry = () => {
    setState({ kind: 'loading' });
    setAttempt((n) => n + 1);
  };

  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col gap-6 px-4 py-6">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-brand-700 text-2xl font-bold">{t('app.name')}</h1>
          <p className="text-stone-600">{t('app.tagline')}</p>
        </div>
        <button
          type="button"
          onClick={toggle}
          aria-label={t('lang.toggleLabel')}
          className="hover:bg-brand-50 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium"
        >
          {t('lang.toggle')}
        </button>
      </header>

      <section
        aria-labelledby="status-title"
        className="rounded-lg border border-stone-200 bg-white p-4 shadow-sm"
      >
        <h2 id="status-title" className="mb-3 font-semibold">
          {t('status.title')}
        </h2>

        {state.kind === 'loading' && <p className="text-stone-500">{t('status.checking')}</p>}

        {state.kind === 'unreachable' && (
          <div className="flex items-center justify-between gap-4">
            <p className="text-red-700">{t('status.unreachable')}</p>
            <button
              type="button"
              onClick={retry}
              className="bg-brand-600 hover:bg-brand-700 rounded-md px-3 py-1.5 text-sm text-white"
            >
              {t('status.retry')}
            </button>
          </div>
        )}

        {state.kind === 'ok' && (
          <dl className="grid grid-cols-2 gap-2">
            <dt className="text-stone-600">{t('status.api')}</dt>
            <dd className="font-medium text-green-700">{t('status.up')}</dd>
            <dt className="text-stone-600">{t('status.database')}</dt>
            <dd
              className={
                state.health.database === 'up'
                  ? 'font-medium text-green-700'
                  : 'font-medium text-red-700'
              }
            >
              {state.health.database === 'up' ? t('status.up') : t('status.down')}
            </dd>
          </dl>
        )}
      </section>

      <p className="text-sm text-stone-500">{t('phase0.note')}</p>
    </div>
  );
}
