import { get } from '../../api/http';
import type { Dashboard } from '../../api/types';
import { hrefFor } from '../../app/routes';
import { useSession } from '../../app/session';
import { Icon } from '../../components/icons';
import { Card, ErrorBanner, IconChip, PageHeader, Spinner, Stat } from '../../components/ui';
import { formatMoney, formatQty } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';
import { TransactionList } from '../history/TransactionList';

export function DashboardPage() {
  const { t } = useI18n();
  const { session } = useSession();
  const state = useAsync(
    (signal) => get<Dashboard>('/dashboard/summary', signal).then((r) => r.data),
    [],
  );

  if (state.status === 'error' && !state.data)
    return <ErrorBanner error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Spinner label={t('common.loading')} />;
  const d = state.data;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('dashboard.greeting', { name: session.user.name })}
        subtitle={t('dashboard.todaySubtitle', { business: session.business.name, date: d.date })}
        actions={
          <a
            href={hrefFor('voice')}
            className="bg-brand-700 hover:bg-brand-800 inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors"
          >
            <Icon name="mic" size={18} />
            {t('dashboard.speakCta')}
          </a>
        }
      />

      <section aria-labelledby="today-title" className="flex flex-col gap-3">
        <h2 id="today-title" className="text-sm font-semibold tracking-wide text-stone-500">
          {t('dashboard.title')}
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            icon="bag"
            tone="green"
            label={t('dashboard.sales')}
            value={formatMoney(d.sales.total)}
            hint={`${t('dashboard.bills', { count: d.sales.count })} · ${t('dashboard.onCredit', { amount: formatMoney(d.sales.onCredit) })}`}
          />
          <Stat
            icon="truck"
            tone="blue"
            label={t('dashboard.purchases')}
            value={formatMoney(d.purchases.total)}
            hint={t('dashboard.bills', { count: d.purchases.count })}
          />
          <Stat
            icon="arrowIn"
            tone="green"
            label={t('dashboard.moneyIn')}
            value={formatMoney(d.moneyIn.total)}
            hint={(['CASH', 'UPI', 'BANK'] as const)
              .map((m) => `${t(`mode.${m}`)} ${formatMoney(d.moneyIn.byMode[m])}`)
              .join(' · ')}
          />
          <Stat
            icon="arrowOut"
            tone="peach"
            label={t('dashboard.moneyOut')}
            value={formatMoney(d.moneyOut.total)}
          />
        </div>
      </section>

      <section aria-labelledby="udhaar-title" className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 id="udhaar-title" className="text-sm font-semibold tracking-wide text-stone-500">
            {t('dashboard.udhaarSection')}
          </h2>
          <a
            href={hrefFor('udhaar')}
            className="text-brand-700 text-sm font-semibold hover:underline"
          >
            {t('dashboard.viewAll')}
          </a>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Stat
            emphasis="green"
            icon="arrowIn"
            tone="green"
            label={t('dashboard.receivable')}
            value={formatMoney(d.outstanding.totalReceivable)}
            hint={t('dashboard.parties', { count: d.outstanding.receivableParties })}
          />
          <Stat
            emphasis="red"
            icon="arrowOut"
            tone="red"
            label={t('dashboard.payable')}
            value={formatMoney(d.outstanding.totalPayable)}
            hint={t('dashboard.parties', { count: d.outstanding.payableParties })}
          />
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title={t('dashboard.stockByGodown')}
          icon="warehouse"
          actions={
            <a
              href={hrefFor('stock')}
              className="text-brand-700 text-sm font-semibold hover:underline"
            >
              {t('dashboard.viewAll')}
            </a>
          }
        >
          <ul className="grid gap-3 sm:grid-cols-2">
            {d.stock.godowns.map((g) => (
              <li
                key={g.godown.id}
                className="rounded-xl border border-stone-200/80 bg-stone-50/60 p-4"
              >
                <div className="flex items-center gap-3">
                  <IconChip name="warehouse" tone="blue" size="sm" />
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-stone-900">{g.godown.name}</div>
                    <div className="text-xs text-stone-500">{g.godown.code}</div>
                  </div>
                </div>
                <div className="mt-3 text-xl font-bold tabular-nums text-stone-900">
                  {g.totals.map((x) => `${formatQty(x.quantity)} ${x.unit}`).join(' · ')}
                </div>
                <div className="text-sm text-stone-500">
                  {t('dashboard.itemsInStock', { count: g.itemsInStock })}
                </div>
              </li>
            ))}
          </ul>
          {d.stock.negativeStock.length > 0 && (
            <div className="mt-3 rounded-xl border border-red-100 bg-red-50 p-3 text-sm text-red-800">
              <div className="flex items-center gap-2 font-semibold">
                <Icon name="alert" size={16} />
                {t('dashboard.negativeStock')}
              </div>
              {d.stock.negativeStock.map((n) => (
                <div key={`${n.godown}-${n.item}`} className="mt-1">
                  {n.godown} · {n.item}: {formatQty(n.quantityBase)} {n.baseUnit}
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card
          title={t('dashboard.recent')}
          icon="receipt"
          actions={
            <a
              href={hrefFor('history')}
              className="text-brand-700 text-sm font-semibold hover:underline"
            >
              {t('dashboard.viewAll')}
            </a>
          }
        >
          <TransactionList rows={d.recentTransactions} />
        </Card>
      </div>
    </div>
  );
}
