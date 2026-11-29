import { useState } from 'react';
import { AGEING_BUCKETS } from '@boltabiz/shared';
import { get, qs } from '../../api/http';
import { navigate, useRouteParam } from '../../app/routes';
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  PageHeader,
  pillClass,
  Spinner,
  Stat,
  TableWrap,
  td,
  tdNum,
  th,
} from '../../components/ui';
import { formatMoney } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';
import { BUCKET_TONE, formatDate } from './format';
import { PartyPage } from './PartyPage';
import { RemindersPanel } from './RemindersPanel';
import type { AgeingBucket, Bill, Overview, PartyList, SideOverview, UdhaarSide } from './types';

const input =
  'w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 transition-colors hover:border-stone-400';

type Tab = 'overview' | 'reminders' | 'RECEIVABLE' | 'PAYABLE';

/** Bills of one ageing bucket, opened from the overview. */
function BucketBills({
  side,
  bucket,
  onClose,
}: {
  side: UdhaarSide;
  bucket: AgeingBucket;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const state = useAsync(
    (signal) =>
      get<{ bills: Bill[] }>(`/udhaar/bills${qs({ side, bucket })}`, signal).then((r) => r.data),
    [side, bucket],
  );
  return (
    <Card
      title={`${t(side === 'RECEIVABLE' ? 'udhaar.receivable' : 'udhaar.payable')} · ${t(`bucket.${bucket}`)}`}
      icon="receipt"
      actions={
        <Button variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      {state.status === 'loading' && <Spinner label={t('common.loading')} />}
      {state.status === 'error' && <ErrorBanner error={state.error} onRetry={state.reload} />}
      {state.data && state.data.bills.length === 0 && (
        <EmptyState icon="checkCircle">{t('udhaar.noBills')}</EmptyState>
      )}
      {state.data && state.data.bills.length > 0 && (
        <TableWrap>
          <table className="w-full">
            <thead>
              <tr>
                <th className={th}>{t('udhaar.party')}</th>
                <th className={th}>{t('udhaar.bill')}</th>
                <th className={th}>{t('udhaar.dueDate')}</th>
                <th className={`${th} text-right`}>{t('udhaar.remaining')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {state.data.bills.map((b) => (
                <tr
                  key={b.id}
                  className="cursor-pointer hover:bg-stone-50"
                  onClick={() => navigate('udhaar', b.partyId)}
                >
                  <td className={`${td} font-semibold`}>
                    <a href={`#/udhaar/${b.partyId}`} className="hover:underline">
                      {b.partyName}
                    </a>
                  </td>
                  <td className={td}>
                    #{b.voucherNo} · {formatDate(b.billDate, lang)}
                  </td>
                  <td className={td}>
                    {b.dueDate ? formatDate(b.dueDate, lang) : t('udhaar.noDueDate')}
                    {b.daysOverdue !== null && b.daysOverdue > 0 && (
                      <span className="ml-1 text-xs text-red-700">
                        {t('udhaar.daysLate', { n: b.daysOverdue })}
                      </span>
                    )}
                  </td>
                  <td className={`${tdNum} font-semibold`}>{formatMoney(b.outstanding)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </Card>
  );
}

function Ageing({
  side,
  data,
  onPick,
}: {
  side: UdhaarSide;
  data: SideOverview;
  onPick: (bucket: AgeingBucket) => void;
}) {
  const { t } = useI18n();
  const max = Math.max(1, ...data.ageing.map((a) => Number(a.amount)));
  return (
    <Card
      title={t(side === 'RECEIVABLE' ? 'udhaar.ageingReceivable' : 'udhaar.ageingPayable')}
      icon={side === 'RECEIVABLE' ? 'arrowIn' : 'arrowOut'}
      iconTone={side === 'RECEIVABLE' ? 'green' : 'red'}
    >
      <ul className="flex flex-col gap-1">
        {data.ageing.map((a) => (
          <li key={a.bucket}>
            <button
              type="button"
              disabled={a.bills === 0}
              onClick={() => onPick(a.bucket)}
              className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-stone-50 disabled:cursor-default disabled:hover:bg-transparent"
            >
              <span className="w-32 shrink-0 text-sm text-stone-700">
                {t(`bucket.${a.bucket}`)}
              </span>
              <span className="h-2 flex-1 overflow-hidden rounded-full bg-stone-100">
                <span
                  className={`block h-full rounded-full ${BUCKET_TONE[a.bucket] === 'red' ? 'bg-red-400' : BUCKET_TONE[a.bucket] === 'amber' ? 'bg-peach-400' : BUCKET_TONE[a.bucket] === 'green' ? 'bg-brand-400' : 'bg-stone-300'}`}
                  style={{ width: `${(Number(a.amount) / max) * 100}%` }}
                />
              </span>
              <span className="w-28 shrink-0 text-right text-sm font-semibold tabular-nums">
                {formatMoney(a.amount)}
              </span>
              <span className="w-10 shrink-0 text-right text-xs text-stone-500">{a.bills}</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function OverviewTab() {
  const { t, lang } = useI18n();
  const [drill, setDrill] = useState<{ side: UdhaarSide; bucket: AgeingBucket } | null>(null);
  const state = useAsync(
    (signal) => get<Overview>('/udhaar/overview', signal).then((r) => r.data),
    [],
  );
  if (state.status === 'error') return <ErrorBanner error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Spinner label={t('common.loading')} />;
  const o = state.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Stat
          emphasis="green"
          icon="arrowIn"
          tone="green"
          label={t('udhaar.receivable')}
          value={formatMoney(o.receivable.total)}
          {...(o.receivable.onAccount !== '0.00' && {
            hint: t('udhaar.onAccountHint', { amount: formatMoney(o.receivable.onAccount) }),
          })}
        />
        <Stat
          emphasis="red"
          icon="arrowOut"
          tone="red"
          label={t('udhaar.payable')}
          value={formatMoney(o.payable.total)}
        />
        <Stat
          icon="alert"
          tone="red"
          label={t('udhaar.overdue')}
          value={formatMoney(o.receivable.overdue)}
          hint={t('udhaar.overdueCustomers', { n: o.receivable.overdueParties })}
        />
        <Stat
          icon="flag"
          tone="amber"
          label={t('udhaar.dueSoon', { n: o.dueSoonDays })}
          value={formatMoney(o.receivable.dueSoon)}
          hint={t('udhaar.customersCount', { n: o.receivable.dueSoonParties })}
        />
        <Stat
          icon="truck"
          tone="blue"
          label={t('udhaar.supplierDueSoon', { n: o.dueSoonDays })}
          value={formatMoney(o.payable.dueSoon)}
          {...(o.payable.overdue !== '0.00' && {
            hint: t('udhaar.supplierOverdue', { amount: formatMoney(o.payable.overdue) }),
          })}
        />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Ageing
          side="RECEIVABLE"
          data={o.receivable}
          onPick={(bucket) => setDrill({ side: 'RECEIVABLE', bucket })}
        />
        <Ageing
          side="PAYABLE"
          data={o.payable}
          onPick={(bucket) => setDrill({ side: 'PAYABLE', bucket })}
        />
      </div>
      {drill && <BucketBills {...drill} onClose={() => setDrill(null)} />}
      <Card title={t('udhaar.upcomingSupplier')} icon="truck" iconTone="blue">
        {o.upcomingSupplierBills.length === 0 ? (
          <EmptyState icon="checkCircle">{t('udhaar.noUpcomingSupplier')}</EmptyState>
        ) : (
          <ul className="divide-y divide-stone-100">
            {o.upcomingSupplierBills.map((b) => (
              <li key={b.id}>
                <a
                  href={`#/udhaar/${b.partyId}`}
                  className="flex items-center justify-between gap-3 py-2.5 hover:bg-stone-50"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-stone-900">
                      {b.partyName}
                    </span>
                    <span className="text-xs text-stone-500">
                      #{b.voucherNo} · {t('udhaar.dueOn', { date: formatDate(b.dueDate, lang) })}
                    </span>
                  </span>
                  <span className="font-semibold tabular-nums">{formatMoney(b.outstanding)}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

const SORTS = ['outstanding', 'overdue', 'oldest', 'due', 'name'] as const;
const PAGE_SIZE = 20;

function PartiesTab({ side }: { side: UdhaarSide }) {
  const { t, lang } = useI18n();
  const [q, setQ] = useState('');
  const [bucket, setBucket] = useState<AgeingBucket | ''>('');
  const [sort, setSort] = useState<(typeof SORTS)[number]>('outstanding');
  const [page, setPage] = useState(1);
  const state = useAsync(
    (signal) =>
      get<PartyList>(
        `/udhaar/parties${qs({ side, q: q.trim(), bucket, sort, page, limit: PAGE_SIZE })}`,
        signal,
      ).then((r) => r.data),
    [side, q, bucket, sort, page],
  );
  const pages = state.data ? Math.max(1, Math.ceil(state.data.total / PAGE_SIZE)) : 1;
  return (
    <Card>
      <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-xs text-stone-500">
          {t('udhaar.search')}
          <input
            className={input}
            type="search"
            value={q}
            placeholder={t('udhaar.searchPlaceholder')}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-stone-500">
          {t('udhaar.filterAgeing')}
          <select
            className={input}
            value={bucket}
            onChange={(e) => {
              setBucket(e.target.value as AgeingBucket | '');
              setPage(1);
            }}
          >
            <option value="">{t('common.all')}</option>
            {AGEING_BUCKETS.map((b) => (
              <option key={b} value={b}>
                {t(`bucket.${b}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-stone-500">
          {t('udhaar.sortBy')}
          <select
            className={input}
            value={sort}
            onChange={(e) => setSort(e.target.value as (typeof SORTS)[number])}
          >
            {SORTS.map((s) => (
              <option key={s} value={s}>
                {t(`udhaar.sort.${s}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {state.status === 'error' && <ErrorBanner error={state.error} onRetry={state.reload} />}
      {state.status === 'loading' && !state.data && <Spinner label={t('common.loading')} />}
      {state.data && state.data.parties.length === 0 && (
        <EmptyState icon="wallet">
          {q || bucket
            ? t('udhaar.noMatches')
            : t(side === 'RECEIVABLE' ? 'udhaar.noCustomers' : 'udhaar.noSuppliers')}
        </EmptyState>
      )}
      {state.data && state.data.parties.length > 0 && (
        <ul className="-mx-2 flex flex-col divide-y divide-stone-100">
          {state.data.parties.map((p) => (
            <li key={p.partyId}>
              <a
                href={`#/udhaar/${p.partyId}`}
                className="flex items-center gap-3 rounded-xl px-2 py-3 hover:bg-stone-50"
              >
                <Avatar name={p.name} tone={side === 'PAYABLE' ? 'red' : 'green'} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-stone-900">{p.name}</span>
                  <span className="block text-xs text-stone-500">
                    {[
                      p.phone,
                      p.nextDueDate &&
                        t('udhaar.nextDue', { date: formatDate(p.nextDueDate, lang) }),
                      p.oldestUnpaidBillDate &&
                        t('udhaar.oldestBill', { date: formatDate(p.oldestUnpaidBillDate, lang) }),
                      p.lastPaymentDate &&
                        t('udhaar.lastPayment', { date: formatDate(p.lastPaymentDate, lang) }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <span className="shrink-0 text-right tabular-nums">
                  <span
                    className={`block text-base font-bold ${side === 'PAYABLE' ? 'text-red-700' : 'text-brand-800'}`}
                  >
                    {formatMoney(p.outstanding)}
                  </span>
                  {p.overdue !== '0.00' ? (
                    <Badge tone="red">
                      {t('udhaar.overdueAmount', { amount: formatMoney(p.overdue) })}
                    </Badge>
                  ) : p.noDueDateBills > 0 && p.nextDueDate === null ? (
                    <Badge>{t('udhaar.noDueDate')}</Badge>
                  ) : (
                    <Badge tone="green">{t('bucket.NOT_DUE')}</Badge>
                  )}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {state.data && pages > 1 && (
        <div className="mt-4 flex items-center justify-between gap-2">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            {t('udhaar.prev')}
          </Button>
          <span className="text-sm text-stone-500">{t('udhaar.pageOf', { page, pages })}</span>
          <Button
            variant="secondary"
            disabled={page >= pages}
            onClick={() => setPage((p) => p + 1)}
          >
            {t('udhaar.next')}
          </Button>
        </div>
      )}
    </Card>
  );
}

/** Udhaar: overview, customers, suppliers, reminders; `#/udhaar/<partyId>` opens a party. */
export function UdhaarPage() {
  const { t } = useI18n();
  const partyId = useRouteParam();
  const [tab, setTab] = useState<Tab>('overview');
  if (partyId) return <PartyPage partyId={partyId} />;
  const tabs: [Tab, string][] = [
    ['overview', t('udhaar.tabOverview')],
    ['RECEIVABLE', t('udhaar.tabCustomers')],
    ['PAYABLE', t('udhaar.tabSuppliers')],
    ['reminders', t('udhaar.tabReminders')],
  ];
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('udhaar.title')} subtitle={t('udhaar.subtitle')} icon="wallet" />
      <div role="tablist" className="flex flex-wrap gap-2">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={pillClass(tab === id)}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'overview' && <OverviewTab />}
      {(tab === 'RECEIVABLE' || tab === 'PAYABLE') && <PartiesTab key={tab} side={tab} />}
      {tab === 'reminders' && <RemindersPanel />}
    </div>
  );
}
