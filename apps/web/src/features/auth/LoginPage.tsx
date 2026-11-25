import { useState, type FormEvent, type ReactNode } from 'react';
import { get, post } from '../../api/http';
import type { DemoAccount, Session } from '../../api/types';
import { Icon } from '../../components/icons';
import { Logo } from '../../components/Logo';
import { Avatar, Badge, Button, Card, ErrorBanner, Spinner } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';

export function LoginPage({
  onLoggedIn,
  toggle,
}: {
  onLoggedIn: (s: Session) => void;
  toggle: ReactNode;
}) {
  const { t } = useI18n();
  const accounts = useAsync(
    (signal) => get<DemoAccount[]>('/auth/demo-accounts', signal).then((r) => r.data),
    [],
  );
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function login(p: string) {
    setBusy(true);
    setError(null);
    try {
      onLoggedIn((await post<Session>('/auth/demo-login', { phone: p })).data);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void login(phone.trim());
  };

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 px-4 py-8">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <h1>
            <Logo size="lg" />
          </h1>
          <p className="text-stone-600">{t('app.tagline')}</p>
        </div>
        {toggle}
      </div>

      <Card title={t('auth.title')} icon="user">
        <p className="mb-4 text-sm text-stone-600">{t('auth.subtitle')}</p>
        {accounts.status === 'loading' && <Spinner label={t('common.loading')} />}
        {accounts.status === 'error' && (
          <ErrorBanner error={accounts.error} onRetry={accounts.reload} />
        )}
        {accounts.data && (
          <ul aria-label={t('auth.accounts')} className="mb-4 grid gap-2">
            {accounts.data.map((a) => (
              <li key={`${a.businessId}-${a.phone}`}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void login(a.phone)}
                  className="hover:border-brand-200 hover:bg-brand-50/50 flex w-full items-center gap-3 rounded-xl border border-stone-200 px-3 py-2.5 text-left transition-colors disabled:opacity-60"
                >
                  <Avatar name={a.name} tone={a.role === 'OWNER' ? 'green' : 'blue'} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-stone-900">{a.name}</span>
                    <span className="block truncate text-xs text-stone-500">
                      {a.businessName} · {a.phone}
                    </span>
                  </span>
                  <Badge tone={a.role === 'OWNER' ? 'green' : 'blue'}>{t(`role.${a.role}`)}</Badge>
                </button>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={submit} className="flex flex-col gap-2">
          <label htmlFor="phone" className="text-sm font-medium">
            {t('auth.phone')}
          </label>
          <div className="flex gap-2">
            <input
              id="phone"
              inputMode="numeric"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="focus:border-brand-600 min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-3 py-2"
            />
            <Button type="submit" disabled={busy || phone.trim().length < 10}>
              <Icon name="lock" size={16} />
              {t('auth.login')}
            </Button>
          </div>
        </form>
        {error !== null && (
          <div className="mt-3">
            <ErrorBanner error={error} />
          </div>
        )}
        <p className="mt-4 flex items-start gap-2 text-xs text-stone-500">
          <Icon name="info" size={14} className="mt-0.5 shrink-0" />
          {t('auth.demoNote')}
        </p>
      </Card>
    </div>
  );
}
