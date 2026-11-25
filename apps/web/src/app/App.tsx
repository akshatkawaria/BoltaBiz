import { ErrorBanner, Spinner } from '../components/ui';
import { LoginPage } from '../features/auth/LoginPage';
import { AuditPage } from '../features/audit/AuditPage';
import { DashboardPage } from '../features/dashboard/DashboardPage';
import { HistoryPage } from '../features/history/HistoryPage';
import { InventoryPage } from '../features/inventory/InventoryPage';
import { OutstandingPage } from '../features/udhaar/OutstandingPage';
import { VoicePage } from '../features/voice/VoicePage';
import { useI18n } from '../lib/i18n/useI18n';
import { hrefFor, ROUTE_LABELS, ROUTES, useRoute, type Route } from './routes';
import { SessionGate, useSession } from './session';

function LanguageToggle() {
  const { t, toggle } = useI18n();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={t('lang.toggleLabel')}
      className="hover:bg-brand-50 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium"
    >
      {t('lang.toggle')}
    </button>
  );
}

function Shell() {
  const { t } = useI18n();
  const { session, logout } = useSession();
  const route = useRoute();

  const pages: Record<Route, React.ReactNode> = {
    dashboard: <DashboardPage />,
    voice: <VoicePage />,
    stock: <InventoryPage />,
    audit: <AuditPage />,
    history: <HistoryPage />,
    udhaar: <OutstandingPage />,
  };

  return (
    <div className="min-h-dvh pb-20 md:pb-6">
      <header className="sticky top-0 z-10 border-b border-stone-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-2">
          <div className="min-w-0">
            <a href={hrefFor('dashboard')} className="text-brand-700 text-lg font-bold">
              {t('app.name')}
            </a>
            <div className="truncate text-xs text-stone-600">
              {session.business.name} · {session.user.name} ({t(`role.${session.role}`)})
            </div>
          </div>
          <div className="flex items-center gap-2">
            <LanguageToggle />
            <button
              type="button"
              onClick={() => void logout()}
              className="rounded-md px-2 py-1.5 text-sm text-stone-600 hover:bg-stone-100"
            >
              {t('auth.logout')}
            </button>
          </div>
        </div>
        <nav aria-label="primary" className="mx-auto hidden max-w-6xl gap-1 px-4 pb-2 md:flex">
          {ROUTES.map((r) => (
            <a
              key={r}
              href={hrefFor(r)}
              aria-current={route === r ? 'page' : undefined}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium ${route === r ? 'bg-brand-700 text-white' : 'text-stone-700 hover:bg-stone-100'}`}
            >
              {t(ROUTE_LABELS[r])}
            </a>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-4">{pages[route]}</main>

      {/* Bottom tab bar on phones */}
      <nav
        aria-label="primary mobile"
        className="fixed inset-x-0 bottom-0 z-10 grid grid-cols-6 border-t border-stone-200 bg-white md:hidden"
      >
        {ROUTES.map((r) => (
          <a
            key={r}
            href={hrefFor(r)}
            aria-current={route === r ? 'page' : undefined}
            className={`px-1 py-2.5 text-center text-xs leading-tight ${route === r ? 'text-brand-700 font-semibold' : 'text-stone-600'}`}
          >
            {t(ROUTE_LABELS[r])}
          </a>
        ))}
      </nav>
    </div>
  );
}

export function App() {
  const { t } = useI18n();
  return (
    <SessionGate
      loading={
        <div className="grid min-h-dvh place-items-center">
          <Spinner label={t('common.loading')} />
        </div>
      }
      error={(retry, e) => (
        <div className="mx-auto max-w-md p-4">
          <ErrorBanner error={e} onRetry={retry} />
        </div>
      )}
      login={(onLoggedIn) => <LoginPage onLoggedIn={onLoggedIn} toggle={<LanguageToggle />} />}
    >
      <Shell />
    </SessionGate>
  );
}
