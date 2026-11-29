import { useRef, useState } from 'react';
import { get, patch, post } from '../../api/http';
import { hrefFor } from '../../app/routes';
import { useSession } from '../../app/session';
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  PageHeader,
  Spinner,
  Stat,
  TableWrap,
  td,
  tdNum,
  th,
} from '../../components/ui';
import { formatMoney, newIdempotencyKey } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';
import {
  BUCKET_TONE,
  fillOldestFirst,
  formatDate,
  fromPaise,
  STATUS_TONE,
  toPaise,
} from './format';
import { PartyFollowUps } from './PartyFollowUps';
import { Statement } from './Statement';
import { WhatsAppComposer } from './WhatsAppComposer';
import { WhatsAppPreference } from './WhatsAppPreference';
import type { Bill, DueDateChange, OpenPayment, PartyDetail, UdhaarSide } from './types';

const field =
  'rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 transition-colors hover:border-stone-400';
const input = `w-full ${field}`;

type PaymentPreview = {
  canPost: boolean;
  confirm: { previewToken: string; transaction: unknown } | null;
  transaction: {
    party: { balanceBefore: string; balanceAfter: string } | null;
    totalAmount: string;
  };
  udhaar: {
    allocations: { billId: string; voucherNo: number; amount: string; outstandingAfter: string }[];
    onAccount: string | null;
  };
};

/**
 * Records a payment through the existing /payments preview → confirm workflow, optionally
 * settling chosen bills. One Idempotency-Key per preview, reused on retry: never posts twice.
 */
function RecordPayment({
  partyId,
  side,
  bills,
  onDone,
}: {
  partyId: string;
  side: UdhaarSide;
  bills: Bill[];
  onDone: () => void;
}) {
  const { t } = useI18n();
  const open = bills.filter((b) => b.side === side && toPaise(b.outstanding) > 0);
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<'CASH' | 'UPI' | 'BANK'>('CASH');
  const [split, setSplit] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PaymentPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const keys = useRef(new Map<string, string>());

  const allocated = Object.values(split).reduce((s, v) => s + toPaise(v), 0);
  const allocations = Object.entries(split)
    .filter(([, v]) => toPaise(v) > 0)
    .map(([billId, v]) => ({ billId, amount: fromPaise(toPaise(v)) }));

  async function doPreview() {
    setBusy(true);
    setError(null);
    try {
      const res = await post<PaymentPreview>('/payments/preview', {
        type: side === 'RECEIVABLE' ? 'PAYMENT_IN' : 'PAYMENT_OUT',
        partyId,
        amount: fromPaise(toPaise(amount)),
        mode,
        ...(allocations.length > 0 && { allocations }),
      });
      setPreview(res.data);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!preview?.confirm) return;
    const token = preview.confirm.previewToken;
    const key = keys.current.get(token) ?? newIdempotencyKey();
    keys.current.set(token, key);
    setBusy(true);
    setError(null);
    try {
      await post('/payments', preview.confirm, { 'Idempotency-Key': key });
      setAmount('');
      setSplit({});
      setPreview(null);
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title={t(side === 'RECEIVABLE' ? 'udhaar.recordReceived' : 'udhaar.recordPaid')}
      icon="rupee"
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs text-stone-500">
            {t('preview.amount')}
            <input
              className={input}
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value.replace(/[^0-9.]/g, ''));
                setPreview(null);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-stone-500">
            {t('udhaar.mode')}
            <select
              className={input}
              value={mode}
              onChange={(e) => {
                setMode(e.target.value as typeof mode);
                setPreview(null);
              }}
            >
              {(['CASH', 'UPI', 'BANK'] as const).map((m) => (
                <option key={m} value={m}>
                  {t(`mode.${m}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {open.length > 0 && (
          <div className="rounded-xl bg-stone-50 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-stone-800">
                {t('udhaar.settleBills')}
              </span>
              <Button
                variant="ghost"
                disabled={toPaise(amount) <= 0}
                onClick={() => {
                  setSplit(fillOldestFirst(open, amount));
                  setPreview(null);
                }}
              >
                {t('udhaar.fillOldest')}
              </Button>
            </div>
            <ul className="flex flex-col gap-2">
              {open.map((b) => (
                <li key={b.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 text-sm">
                    #{b.voucherNo} ·{' '}
                    <span className="text-stone-500">
                      {t('udhaar.leftOn', { amount: formatMoney(b.outstanding) })}
                    </span>
                  </span>
                  <input
                    aria-label={t('udhaar.amountForBill', { no: b.voucherNo })}
                    className={`${field} w-28 shrink-0 text-right`}
                    inputMode="decimal"
                    value={split[b.id] ?? ''}
                    onChange={(e) => {
                      setSplit((s) => ({ ...s, [b.id]: e.target.value.replace(/[^0-9.]/g, '') }));
                      setPreview(null);
                    }}
                  />
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-stone-500">
              {t('udhaar.splitNote', {
                allocated: formatMoney(fromPaise(allocated)),
                rest: formatMoney(fromPaise(Math.max(0, toPaise(amount) - allocated))),
              })}
            </p>
          </div>
        )}
        {error !== null && <ErrorBanner error={error} />}
        {preview && (
          <div className="rounded-xl border border-brand-100 bg-brand-50/50 p-3 text-sm">
            <div className="font-semibold">{t('udhaar.checkBeforeSaving')}</div>
            {preview.transaction.party && (
              <div>
                {t('preview.udhaar')}: {formatMoney(preview.transaction.party.balanceBefore)} →{' '}
                <b>{formatMoney(preview.transaction.party.balanceAfter)}</b>
              </div>
            )}
            {preview.udhaar.allocations.map((a) => (
              <div key={a.billId}>
                {t('udhaar.previewAlloc', {
                  no: a.voucherNo,
                  amount: formatMoney(a.amount),
                  left: formatMoney(a.outstandingAfter),
                })}
              </div>
            ))}
            {preview.udhaar.onAccount && preview.udhaar.onAccount !== '0.00' && (
              <div>
                {t('udhaar.previewOnAccount', { amount: formatMoney(preview.udhaar.onAccount) })}
              </div>
            )}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {!preview ? (
            <Button disabled={busy || toPaise(amount) <= 0} onClick={() => void doPreview()}>
              {t('udhaar.preview')}
            </Button>
          ) : (
            <>
              <Button disabled={busy || !preview.confirm} onClick={() => void confirm()}>
                {t('udhaar.confirmPayment')}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => setPreview(null)}>
                {t('udhaar.edit')}
              </Button>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

/** Owner: set or clear a bill's due date with a reason; shows the change history. */
function DueDateEditor({ bill, onDone }: { bill: Bill; onDone: () => void }) {
  const { t, lang } = useI18n();
  const [date, setDate] = useState(bill.dueDate ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const history = useAsync(
    (signal) =>
      get<DueDateChange[]>(`/udhaar/bills/${bill.id}/due-date-history`, signal).then((r) => r.data),
    [bill.id],
  );
  async function save(dueDate: string | null) {
    setBusy(true);
    setError(null);
    try {
      await patch(`/udhaar/bills/${bill.id}/due-date`, { dueDate, reason });
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-stone-50 p-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-stone-500">
          {t('udhaar.dueDate')}
          <input
            className={input}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-stone-500">
          {t('udhaar.reason')}
          <input className={input} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
      {error !== null && <ErrorBanner error={error} />}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy || !date || reason.trim().length < 3}
          onClick={() => void save(date)}
        >
          {t('udhaar.saveDueDate')}
        </Button>
        {bill.dueDate && (
          <Button
            variant="secondary"
            disabled={busy || reason.trim().length < 3}
            onClick={() => void save(null)}
          >
            {t('udhaar.clearDueDate')}
          </Button>
        )}
      </div>
      {history.data && history.data.length > 0 && (
        <ul className="text-xs text-stone-500">
          {history.data.map((h) => (
            <li key={h.id}>
              {t('udhaar.dueChanged', {
                from: h.oldDueDate ? formatDate(h.oldDueDate, lang) : t('udhaar.noDueDate'),
                to: h.newDueDate ? formatDate(h.newDueDate, lang) : t('udhaar.noDueDate'),
                who: h.changedBy,
              })}
              {h.reason && ` — ${h.reason}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BillsTable({
  bills,
  isOwner,
  onChanged,
}: {
  bills: Bill[];
  isOwner: boolean;
  onChanged: () => void;
}) {
  const { t, lang } = useI18n();
  const [editing, setEditing] = useState<string | null>(null);
  if (bills.length === 0) return <EmptyState icon="receipt">{t('udhaar.noBills')}</EmptyState>;
  return (
    <>
      {/* Phones: one card per bill */}
      <ul className="flex flex-col divide-y divide-stone-100 sm:hidden">
        {bills.map((b) => (
          <li key={b.id} className="py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-semibold">
                  {t(`type.${b.type}`)} #{b.voucherNo}
                </div>
                <div className="text-xs text-stone-500">
                  {formatDate(b.billDate, lang)} ·{' '}
                  {b.dueDate
                    ? t('udhaar.dueOn', { date: formatDate(b.dueDate, lang) })
                    : t('udhaar.noDueDate')}
                </div>
                {b.bucket && <Badge tone={BUCKET_TONE[b.bucket]}>{t(`bucket.${b.bucket}`)}</Badge>}
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <div className="font-bold">{formatMoney(b.outstanding)}</div>
                <div className="text-xs text-stone-500">
                  {t('udhaar.ofTotal', { amount: formatMoney(b.totalAmount) })}
                </div>
                <Badge tone={STATUS_TONE[b.status]}>{t(`udhaar.status.${b.status}`)}</Badge>
              </div>
            </div>
            {b.allocations && b.allocations.length > 0 && (
              <div className="mt-1 text-xs text-stone-500">
                {b.allocations.map((a) => (
                  <div key={a.id} className={a.active ? '' : 'line-through'}>
                    {t('udhaar.allocLine', {
                      no: a.paymentVoucherNo,
                      date: formatDate(a.paymentDate, lang),
                      amount: formatMoney(a.amount),
                    })}
                  </div>
                ))}
              </div>
            )}
            {isOwner && b.status !== 'SETTLED' && (
              <Button
                variant="ghost"
                className="mt-1 -ml-3"
                onClick={() => setEditing(editing === b.id ? null : b.id)}
                aria-expanded={editing === b.id}
              >
                {t('udhaar.changeDue')}
              </Button>
            )}
            {editing === b.id && (
              <DueDateEditor
                bill={b}
                onDone={() => {
                  setEditing(null);
                  onChanged();
                }}
              />
            )}
          </li>
        ))}
      </ul>
      <div className="hidden sm:block">
        <TableWrap>
          <table className="w-full">
            <thead>
              <tr>
                <th className={th}>{t('udhaar.bill')}</th>
                <th className={th}>{t('udhaar.dueDate')}</th>
                <th className={`${th} text-right`}>{t('udhaar.original')}</th>
                <th className={`${th} text-right`}>{t('udhaar.paid')}</th>
                <th className={`${th} text-right`}>{t('udhaar.remaining')}</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {bills.map((b) => (
                <BillRow
                  key={b.id}
                  bill={b}
                  lang={lang}
                  isOwner={isOwner}
                  editing={editing === b.id}
                  onEdit={() => setEditing(editing === b.id ? null : b.id)}
                  onChanged={() => {
                    setEditing(null);
                    onChanged();
                  }}
                />
              ))}
            </tbody>
          </table>
        </TableWrap>
      </div>
    </>
  );
}

function BillRow({
  bill: b,
  lang,
  isOwner,
  editing,
  onEdit,
  onChanged,
}: {
  bill: Bill;
  lang: 'hi' | 'en';
  isOwner: boolean;
  editing: boolean;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const paid = fromPaise(toPaise(b.totalAmount) - toPaise(b.outstanding));
  return (
    <>
      <tr>
        <td className={td}>
          <div className="font-semibold">
            {t(`type.${b.type}`)} #{b.voucherNo}
          </div>
          <div className="text-xs text-stone-500">{formatDate(b.billDate, lang)}</div>
        </td>
        <td className={td}>
          <div>{b.dueDate ? formatDate(b.dueDate, lang) : t('udhaar.noDueDate')}</div>
          {b.bucket && <Badge tone={BUCKET_TONE[b.bucket]}>{t(`bucket.${b.bucket}`)}</Badge>}
        </td>
        <td className={tdNum}>{formatMoney(b.totalAmount)}</td>
        <td className={tdNum}>
          {formatMoney(paid)}
          {b.allocations && b.allocations.length > 0 && (
            <div className="text-xs text-stone-500">
              {b.allocations.map((a) => (
                <div key={a.id} className={a.active ? '' : 'line-through'}>
                  {t('udhaar.allocLine', {
                    no: a.paymentVoucherNo,
                    date: formatDate(a.paymentDate, lang),
                    amount: formatMoney(a.amount),
                  })}
                </div>
              ))}
            </div>
          )}
        </td>
        <td className={`${tdNum} font-semibold`}>
          {formatMoney(b.outstanding)}
          <div>
            <Badge tone={STATUS_TONE[b.status]}>{t(`udhaar.status.${b.status}`)}</Badge>
          </div>
        </td>
        <td className={td}>
          {isOwner && b.status !== 'SETTLED' && (
            <Button variant="ghost" onClick={onEdit} aria-expanded={editing}>
              {t('udhaar.changeDue')}
            </Button>
          )}
        </td>
      </tr>
      {editing && (
        <tr>
          <td colSpan={6} className="px-3 pb-3">
            <DueDateEditor bill={b} onDone={onChanged} />
          </td>
        </tr>
      )}
    </>
  );
}

/** Owner: apply money already received/paid (on account) to open bills. */
function OnAccount({
  payments,
  bills,
  isOwner,
  onDone,
}: {
  payments: OpenPayment[];
  bills: Bill[];
  isOwner: boolean;
  onDone: () => void;
}) {
  const { t, lang } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const unapplied = payments.filter((p) => toPaise(p.unallocated) > 0);
  if (unapplied.length === 0) return null;
  async function apply(p: OpenPayment) {
    const split = fillOldestFirst(
      bills.filter((b) => b.side === p.side),
      p.unallocated,
    );
    const allocations = Object.entries(split).map(([billId, amount]) => ({ billId, amount }));
    if (allocations.length === 0) return;
    setBusy(p.id);
    setError(null);
    try {
      await post('/udhaar/allocations', { paymentId: p.id, allocations });
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }
  return (
    <Card title={t('udhaar.onAccountTitle')} icon="info" iconTone="blue">
      <p className="mb-3 text-sm text-stone-600">{t('udhaar.onAccountExplain')}</p>
      {error !== null && <ErrorBanner error={error} />}
      <ul className="divide-y divide-stone-100">
        {unapplied.map((p) => {
          const hasBills = bills.some((b) => b.side === p.side && toPaise(b.outstanding) > 0);
          return (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="text-sm">
                {t(`type.${p.type}`)} #{p.voucherNo} · {formatDate(p.date, lang)} ·{' '}
                <b>{t('udhaar.unapplied', { amount: formatMoney(p.unallocated) })}</b>
              </span>
              {isOwner && hasBills && (
                <Button variant="secondary" disabled={busy !== null} onClick={() => void apply(p)}>
                  {t('udhaar.applyOldest')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export function PartyPage({ partyId }: { partyId: string }) {
  const { t, lang } = useI18n();
  const { session } = useSession();
  const isOwner = session.role === 'OWNER';
  const [statement, setStatement] = useState(false);
  const [showSettled, setShowSettled] = useState(false);
  const [whatsapp, setWhatsapp] = useState(false);
  const [historyKey, setHistoryKey] = useState(0);
  const state = useAsync(
    (signal) => get<PartyDetail>(`/udhaar/parties/${partyId}`, signal).then((r) => r.data),
    [partyId],
  );
  const back = (
    <a href={hrefFor('udhaar')} className="text-sm font-semibold text-brand-700 hover:underline">
      ← {t('udhaar.back')}
    </a>
  );
  if (state.status === 'error')
    return (
      <div className="flex flex-col gap-3">
        {back}
        <ErrorBanner error={state.error} onRetry={state.reload} />
      </div>
    );
  if (!state.data) return <Spinner label={t('common.loading')} />;
  const d = state.data;
  const openBills = d.bills.filter((b) => b.status !== 'SETTLED');
  const shownBills = showSettled ? d.bills : openBills;
  const sides: UdhaarSide[] = d.sides.length
    ? d.sides.map((s) => s.side)
    : [d.party.type === 'SUPPLIER' ? 'PAYABLE' : 'RECEIVABLE'];
  return (
    <div className="flex flex-col gap-4">
      {back}
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            <Avatar name={d.party.name} tone="blue" />
            {d.party.name}
          </span>
        }
        subtitle={[
          d.party.phone,
          d.party.paymentTermDays !== null && t('udhaar.partyTerm', { n: d.party.paymentTermDays }),
        ]
          .filter(Boolean)
          .join(' · ')}
        actions={
          <div className="flex flex-wrap gap-2">
            {d.sides.some((s) => s.side === 'RECEIVABLE' && s.outstanding !== '0.00') && (
              <Button onClick={() => setWhatsapp((v) => !v)} aria-expanded={whatsapp}>
                {t('whatsapp.prepare')}
              </Button>
            )}
            <Button variant="secondary" onClick={() => setStatement((v) => !v)}>
              {t('udhaar.statement')}
            </Button>
          </div>
        }
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {d.sides.map((s) => (
          <Stat
            key={s.side}
            emphasis={s.side === 'RECEIVABLE' ? 'green' : 'red'}
            icon={s.side === 'RECEIVABLE' ? 'arrowIn' : 'arrowOut'}
            tone={s.side === 'RECEIVABLE' ? 'green' : 'red'}
            label={t(s.side === 'RECEIVABLE' ? 'udhaar.receivable' : 'udhaar.payable')}
            value={formatMoney(s.outstanding)}
            hint={[
              s.overdue !== '0.00' && t('udhaar.overdueAmount', { amount: formatMoney(s.overdue) }),
              s.nextDueDate && t('udhaar.nextDue', { date: formatDate(s.nextDueDate, lang) }),
              s.lastPaymentDate &&
                t('udhaar.lastPayment', { date: formatDate(s.lastPaymentDate, lang) }),
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        ))}
      </div>
      {whatsapp && (
        <WhatsAppComposer
          partyId={d.party.id}
          onRecorded={() => setHistoryKey((k) => k + 1)}
          onClose={() => setWhatsapp(false)}
        />
      )}
      <WhatsAppPreference
        partyId={d.party.id}
        optedOut={d.party.whatsappOptOut}
        isOwner={isOwner}
        onChanged={state.reload}
      />
      {statement && <Statement party={d.party} onClose={() => setStatement(false)} />}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card
            title={t('udhaar.bills')}
            icon="receipt"
            actions={
              <label className="flex items-center gap-2 text-sm text-stone-600">
                <input
                  type="checkbox"
                  checked={showSettled}
                  onChange={(e) => setShowSettled(e.target.checked)}
                />
                {t('udhaar.showSettled')}
              </label>
            }
          >
            <BillsTable bills={shownBills} isOwner={isOwner} onChanged={state.reload} />
          </Card>
          <OnAccount
            payments={d.payments}
            bills={openBills}
            isOwner={isOwner}
            onDone={state.reload}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <PartyFollowUps
            partyId={d.party.id}
            side={sides[0]!}
            refreshKey={historyKey}
            onChanged={state.reload}
          />
          {sides.map((side) => (
            <RecordPayment
              key={side}
              partyId={d.party.id}
              side={side}
              bills={openBills}
              onDone={state.reload}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
