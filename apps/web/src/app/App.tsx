import { Icon, type IconName } from '../components/icons';
import { Logo } from '../components/Logo';
import { ErrorBanner, Spinner } from '../components/ui';
import { LoginPage } from '../features/auth/LoginPage';
import { AssistantPage } from '../features/assistant/AssistantPage';
import { AuditPage } from '../features/audit/AuditPage';
import { DashboardPage } from '../features/dashboard/DashboardPage';
import { HistoryPage } from '../features/history/HistoryPage';
import { InventoryPage } from '../features/inventory/InventoryPage';
import { SetupPage } from '../features/setup/SetupPage';
import { OutstandingPage } from '../features/udhaar/OutstandingPage';
import { VoicePage } from '../features/voice/VoicePage';
import { useI18n } from '../lib/i18n/useI18n';
import { hrefFor, MOBILE_TAB_ROUTES, ROUTE_LABELS, ROUTES, useRoute, type Route } from './routes';
import { SessionGate, useSession } from './session';

const ROUTE_ICONS: Record<Route, IconName> = {
  dashboard: 'home',
  assistant: 'chat',
  voice: 'mic',
  stock: 'box',
  audit: 'clipboard',
  history: 'receipt',
  udhaar: 'wallet',
  setup: 'sliders',
};

function LanguageToggle() {
  const { t, toggle } = useI18n();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={t('lang.toggleLabel')}
      className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3 py-1.5 text-sm font-semibold text-stone-700 transition-colors hover:border-brand-200 hover:bg-brand-50 hover:text-brand-800"
    >
      <Icon name="globe" size={16} />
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
    assistant: <AssistantPage />,
    voice: <VoicePage />,
    stock: <InventoryPage />,
    audit: <AuditPage />,
    history: <HistoryPage />,
    udhaar: <OutstandingPage />,
    setup: <SetupPage />,
  };

  return (
    <div className="min-h-dvh pb-24 md:pb-10">
      <header className="sticky top-0 z-20 border-b border-stone-200/80 bg-white/95 backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <a href={hrefFor('dashboard')} aria-label={t('nav.dashboard')} className="rounded-xl">
              <Logo />
            </a>
            <div className="hidden min-w-0 border-l border-stone-200 pl-3 sm:block">
              <div className="truncate text-sm font-semibold text-stone-800">
                {session.business.name}
              </div>
              <div className="truncate text-xs text-stone-500">
                {session.user.name} · {t(`role.${session.role}`)}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <a
              href={hrefFor('assistant')}
              aria-label={t('nav.assistant')}
              aria-current={route === 'assistant' ? 'page' : undefined}
              className={`inline-grid h-9 w-9 place-items-center rounded-full transition-colors md:hidden ${route === 'assistant' ? 'bg-brand-50 text-brand-800' : 'text-stone-500 hover:bg-stone-100'}`}
            >
              <Icon name="chat" size={18} />
            </a>
            <a
              href={hrefFor('setup')}
              aria-label={t('nav.setup')}
              aria-current={route === 'setup' ? 'page' : undefined}
              className={`inline-grid h-9 w-9 place-items-center rounded-full transition-colors md:hidden ${route === 'setup' ? 'bg-brand-50 text-brand-800' : 'text-stone-500 hover:bg-stone-100'}`}
            >
              <Icon name="sliders" size={18} />
            </a>
            <LanguageToggle />
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium text-stone-500 transition-colors hover:bg-stone-100 hover:text-stone-800"
            >
              <Icon name="logout" size={16} />
              <span className="hidden sm:inline">{t('auth.logout')}</span>
            </button>
          </div>
        </div>
        <div className="mx-auto max-w-6xl px-4 pb-2 text-xs text-stone-500 sm:hidden">
          {session.business.name} · {session.user.name} ({t(`role.${session.role}`)})
        </div>
        <nav aria-label="primary" className="mx-auto hidden max-w-6xl gap-1 px-3 pb-2 md:flex">
          {ROUTES.map((r) => (
            <a
              key={r}
              href={hrefFor(r)}
              aria-current={route === r ? 'page' : undefined}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-semibold transition-colors duration-150 ${
                route === r
                  ? 'bg-brand-50 text-brand-800'
                  : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900'
              }`}
            >
              <Icon name={ROUTE_ICONS[r]} size={18} />
              {t(ROUTE_LABELS[r])}
            </a>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-5 sm:py-6">{pages[route]}</main>

      {/* Bottom tab bar on phones */}
      <nav
        aria-label="primary mobile"
        className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-6 border-t border-stone-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden print:hidden"
      >
        {MOBILE_TAB_ROUTES.map((r) => (
          <a
            key={r}
            href={hrefFor(r)}
            aria-current={route === r ? 'page' : undefined}
            className={`flex flex-col items-center gap-1 px-0.5 pt-2 pb-2.5 text-center text-[11px] leading-tight transition-colors ${
              route === r ? 'text-brand-800 font-semibold' : 'text-stone-500'
            }`}
          >
            <span
              className={`grid h-7 w-12 place-items-center rounded-full transition-colors ${route === r ? 'bg-brand-50' : ''}`}
            >
              <Icon name={ROUTE_ICONS[r]} size={20} />
            </span>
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
