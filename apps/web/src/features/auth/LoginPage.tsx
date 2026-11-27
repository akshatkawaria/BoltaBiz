import { useState, type FormEvent, type ReactNode } from 'react';
import { ApiClientError } from '../../api/client';
import { get, post } from '../../api/http';
import type { DemoAccount, Session } from '../../api/types';
import { Icon } from '../../components/icons';
import { Logo } from '../../components/Logo';
import { Avatar, Badge, Button, Card, ErrorBanner, Spinner } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';

const input =
  'focus:border-brand-600 min-w-0 rounded-xl border border-stone-300 bg-white px-3 py-2 text-base';

/** Phone + password login; the seeded demo accounts are offered only when demo mode is on. */
export function LoginPage({
  onLoggedIn,
  toggle,
}: {
  onLoggedIn: (s: Session) => void;
  toggle: ReactNode;
}) {
  const { t } = useI18n();
  const config = useAsync(
    (signal) => get<{ demoLogin: boolean }>('/auth/config', signal).then((r) => r.data),
    [],
  );
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  /** Someone in several businesses picks one after the password is accepted. */
  const [businesses, setBusinesses] = useState<{ id: string; name: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function run(path: string, body: object) {
    setBusy(true);
    setError(null);
    try {
      onLoggedIn((await post<Session>(path, body)).data);
    } catch (e) {
      const choices =
        e instanceof ApiClientError && e.code === 'VALIDATION_ERROR'
          ? (e.details as { businesses?: { id: string; name: string }[] } | undefined)?.businesses
          : undefined;
      if (choices && choices.length > 1) {
        setBusinesses(choices);
        return;
      }
      // Shown in the user's language; the server's message is English.
      setError(
        e instanceof ApiClientError && e.code === 'UNAUTHENTICATED'
          ? new Error(t('auth.wrongPassword'))
          : e,
      );
    } finally {
      setBusy(false);
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run('/auth/login', { phone: phone.trim(), password });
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

      <Card title={t('auth.passwordTitle')} icon="lock">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm font-medium text-stone-700">
            {t('auth.phone')}
            <input
              inputMode="numeric"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className={input}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium text-stone-700">
            {t('auth.password')}
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={input}
            />
          </label>
          {error !== null && <ErrorBanner error={error} />}
          {businesses && (
            <div className="flex flex-col gap-2 rounded-xl bg-stone-50 p-3">
              <span className="text-sm font-semibold text-stone-700">
                {t('auth.chooseBusiness')}
              </span>
              {businesses.map((b) => (
                <Button
                  key={b.id}
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run('/auth/login', { phone: phone.trim(), password, businessId: b.id })
                  }
                >
                  {b.name}
                </Button>
              ))}
            </div>
          )}
          <Button
            type="submit"
            disabled={busy || phone.trim().length < 10 || password.length === 0}
          >
            <Icon name="lock" size={16} />
            {t('auth.login')}
          </Button>
          <p className="flex items-start gap-2 text-xs text-stone-500">
            <Icon name="info" size={14} className="mt-0.5 shrink-0" />
            {t('auth.noAccount')}
          </p>
        </form>
      </Card>

      {config.data?.demoLogin && (
        <DemoAccounts busy={busy} onPick={(p) => void run('/auth/demo-login', { phone: p })} />
      )}
    </div>
  );
}

function DemoAccounts({ busy, onPick }: { busy: boolean; onPick: (phone: string) => void }) {
  const { t } = useI18n();
  const accounts = useAsync(
    (signal) => get<DemoAccount[]>('/auth/demo-accounts', signal).then((r) => r.data),
    [],
  );
  return (
    <Card title={t('auth.title')} icon="user">
      <p className="mb-4 text-sm text-stone-600">{t('auth.subtitle')}</p>
      {accounts.status === 'loading' && <Spinner label={t('common.loading')} />}
      {accounts.status === 'error' && (
        <ErrorBanner error={accounts.error} onRetry={accounts.reload} />
      )}
      {accounts.data && (
        <ul aria-label={t('auth.accounts')} className="grid gap-2">
          {accounts.data.map((a) => (
            <li key={`${a.businessId}-${a.phone}`}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onPick(a.phone)}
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
      <p className="mt-4 flex items-start gap-2 text-xs text-stone-500">
        <Icon name="info" size={14} className="mt-0.5 shrink-0" />
        {t('auth.demoNote')}
      </p>
    </Card>
  );
}
