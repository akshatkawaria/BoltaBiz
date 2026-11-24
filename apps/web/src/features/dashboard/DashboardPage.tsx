import { get } from '../../api/http';
import type { Dashboard } from '../../api/types';
import { hrefFor } from '../../app/routes';
import { Card, ErrorBanner, Spinner, Stat } from '../../components/ui';
import { formatMoney, formatQty } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';
import { TransactionList } from '../history/TransactionList';

export function DashboardPage() {
  const { t } = useI18n();
  const state = useAsync(
    (signal) => get<Dashboard>('/dashboard/summary', signal).then((r) => r.data),
    [],
  );

  if (state.status === 'error' && !state.data)
    return <ErrorBanner error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Spinner label={t('common.loading')} />;
  const d = state.data;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">
          {t('dashboard.title')}{' '}
          <span className="text-sm font-normal text-stone-500">{d.date}</span>
        </h1>
        <a
          href={hrefFor('voice')}
          className="bg-brand-700 hover:bg-brand-900 rounded-lg px-4 py-2 text-sm font-medium text-white"
        >
          {t('dashboard.speakCta')}
        </a>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={t('dashboard.sales')}
          value={formatMoney(d.sales.total)}
          hint={`${t('dashboard.bills', { count: d.sales.count })} · ${t('dashboard.onCredit', { amount: formatMoney(d.sales.onCredit) })}`}
        />
        <Stat
          label={t('dashboard.purchases')}
          value={formatMoney(d.purchases.total)}
          hint={t('dashboard.bills', { count: d.purchases.count })}
        />
        <Stat
          label={t('dashboard.moneyIn')}
          value={formatMoney(d.moneyIn.total)}
          hint={(['CASH', 'UPI', 'BANK'] as const)
            .map((m) => `${t(`mode.${m}`)} ${formatMoney(d.moneyIn.byMode[m])}`)
            .join(' · ')}
        />
        <Stat label={t('dashboard.moneyOut')} value={formatMoney(d.moneyOut.total)} />
        <Stat
          label={t('dashboard.receivable')}
          value={formatMoney(d.outstanding.totalReceivable)}
          hint={t('dashboard.parties', { count: d.outstanding.receivableParties })}
        />
        <Stat
          label={t('dashboard.payable')}
          value={formatMoney(d.outstanding.totalPayable)}
          hint={t('dashboard.parties', { count: d.outstanding.payableParties })}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t('dashboard.stockByGodown')}>
          <ul className="grid gap-3 sm:grid-cols-2">
            {d.stock.godowns.map((g) => (
              <li key={g.godown.id} className="rounded-lg border border-stone-200 p-3">
                <div className="font-semibold">
                  {g.godown.code} · {g.godown.name}
                </div>
                <div className="text-sm text-stone-600">
                  {t('dashboard.itemsInStock', { count: g.itemsInStock })}
                </div>
                <div className="mt-1 text-sm tabular-nums">
                  {g.totals.map((x) => `${formatQty(x.quantity)} ${x.unit}`).join(' · ')}
                </div>
              </li>
            ))}
          </ul>
          {d.stock.negativeStock.length > 0 && (
            <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              <div className="font-medium">{t('dashboard.negativeStock')}</div>
              {d.stock.negativeStock.map((n) => (
                <div key={`${n.godown}-${n.item}`}>
                  {n.godown} · {n.item}: {formatQty(n.quantityBase)} {n.baseUnit}
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card title={t('dashboard.recent')}>
          <TransactionList rows={d.recentTransactions} />
        </Card>
      </div>
    </div>
  );
}
