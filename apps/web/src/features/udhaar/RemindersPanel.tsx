import { useState } from 'react';
import { get, post } from '../../api/http';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Spinner,
  type Tone,
} from '../../components/ui';
import { formatMoney } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';
import { FollowUpForm } from './FollowUpForm';
import { WhatsAppComposer } from './WhatsAppComposer';
import { formatDate } from './format';
import type { PromiseRow, ReminderDashboard, ReminderKind, ReminderRow } from './types';

const KIND_TONE: Record<ReminderKind, Tone> = {
  UPCOMING: 'blue',
  DUE_TODAY: 'amber',
  OVERDUE: 'red',
  LONG_OVERDUE: 'red',
  PROMISE_MISSED: 'red',
};

const input =
  'rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 transition-colors hover:border-stone-400';

function Snooze({ reminder, onDone }: { reminder: ReminderRow; onDone: () => void }) {
  const { t } = useI18n();
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await post(`/udhaar/reminders/${reminder.id}/snooze`, { until });
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-stone-50 p-3">
      <label className="flex flex-col gap-1 text-xs text-stone-500">
        {t('reminders.snoozeUntil')}
        <input
          className={input}
          type="date"
          value={until}
          onChange={(e) => setUntil(e.target.value)}
        />
      </label>
      {error !== null && <ErrorBanner error={error} />}
      <div>
        <Button disabled={busy || !until} onClick={() => void save()}>
          {t('reminders.snooze')}
        </Button>
      </div>
    </div>
  );
}

export function ReminderCard({
  r,
  onChanged,
  extraActions,
}: {
  r: ReminderRow;
  onChanged: () => void;
  extraActions?: (r: ReminderRow, onChanged: () => void) => React.ReactNode;
}) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState<'follow' | 'snooze' | 'whatsapp' | null>(null);
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <a
            href={`#/udhaar/${r.party.id}`}
            className="font-semibold text-stone-900 hover:underline"
          >
            {r.party.name}
          </a>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-stone-500">
            <Badge tone={KIND_TONE[r.kind]}>{t(`reminders.kind.${r.kind}`)}</Badge>
            {r.side === 'PAYABLE' && <Badge tone="blue">{t('reminders.supplier')}</Badge>}
            {r.bill && <span>#{r.bill.voucherNo}</span>}
            {r.billDueDate && (
              <span>{t('udhaar.dueOn', { date: formatDate(r.billDueDate, lang) })}</span>
            )}
            {r.promise?.promisedDate && (
              <span>
                {t('reminders.promisedOn', { date: formatDate(r.promise.promisedDate, lang) })}
              </span>
            )}
            {r.snoozedUntil && (
              <span>{t('reminders.snoozedUntil', { date: formatDate(r.snoozedUntil, lang) })}</span>
            )}
            {r.party.phone && <span>{r.party.phone}</span>}
          </div>
          {r.lastFollowUp && (
            <div className="mt-1 text-xs text-stone-500">
              {t('reminders.lastAction', {
                action: t(`followUp.action.${r.lastFollowUp.action}`),
              })}
              {r.lastFollowUp.note && ` — ${r.lastFollowUp.note}`}
            </div>
          )}
        </div>
        <div className="shrink-0 text-right">
          <div className="text-base font-bold tabular-nums">{formatMoney(r.outstandingNow)}</div>
          {r.outstandingNow !== r.outstandingAtReminder && (
            <div className="text-xs text-stone-500">
              {t('reminders.wasAmount', { amount: formatMoney(r.outstandingAtReminder) })}
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          aria-expanded={open === 'follow'}
          onClick={() => setOpen(open === 'follow' ? null : 'follow')}
        >
          {t('reminders.record')}
        </Button>
        {r.status === 'OPEN' && (
          <Button
            variant="ghost"
            aria-expanded={open === 'snooze'}
            onClick={() => setOpen(open === 'snooze' ? null : 'snooze')}
          >
            {t('reminders.snooze')}
          </Button>
        )}
        {r.side === 'RECEIVABLE' && (
          <Button
            variant="ghost"
            aria-expanded={open === 'whatsapp'}
            onClick={() => setOpen(open === 'whatsapp' ? null : 'whatsapp')}
          >
            {t('whatsapp.prepare')}
          </Button>
        )}
        {extraActions?.(r, onChanged)}
      </div>
      {open === 'whatsapp' && (
        <WhatsAppComposer
          partyId={r.party.id}
          reminderId={r.id}
          {...(r.bill && { billId: r.bill.id })}
          onRecorded={() => undefined}
          onClose={() => {
            setOpen(null);
            onChanged();
          }}
        />
      )}
      {open === 'follow' && (
        <FollowUpForm
          partyId={r.party.id}
          side={r.side}
          reminderId={r.id}
          {...(r.bill && { billId: r.bill.id })}
          onDone={onChanged}
          onCancel={() => setOpen(null)}
        />
      )}
      {open === 'snooze' && <Snooze reminder={r} onDone={onChanged} />}
    </li>
  );
}

function PromiseItem({ p }: { p: PromiseRow }) {
  const { t, lang } = useI18n();
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-3">
      <div>
        <a href={`#/udhaar/${p.party.id}`} className="font-semibold hover:underline">
          {p.party.name}
        </a>
        <div className="text-xs text-stone-500">
          {t('reminders.promisedOn', { date: formatDate(p.promisedDate, lang) })}
          {p.promisedAmount && ` · ${formatMoney(p.promisedAmount)}`}
          {p.paidSince !== '0.00' &&
            ` · ${t('reminders.paidSince', { amount: formatMoney(p.paidSince) })}`}
        </div>
      </div>
      <div className="font-bold tabular-nums">{formatMoney(p.outstandingNow)}</div>
    </li>
  );
}

const SECTIONS = [
  ['followUpRequired', 'alert', 'red'],
  ['dueToday', 'flag', 'amber'],
  ['overdue', 'alert', 'red'],
  ['dueSoon', 'receipt', 'blue'],
  ['snoozed', 'info', 'stone'],
] as const;

/** Internal reminders for the owner: nothing here is ever sent to a customer automatically. */
export function RemindersPanel({
  extraActions,
}: {
  extraActions?: (r: ReminderRow, onChanged: () => void) => React.ReactNode;
}) {
  const { t, lang } = useI18n();
  const state = useAsync(
    (signal) => get<ReminderDashboard>('/udhaar/reminders', signal).then((r) => r.data),
    [],
  );
  if (state.status === 'error') return <ErrorBanner error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Spinner label={t('common.loading')} />;
  const d = state.data;
  const empty = SECTIONS.every(([k]) => d[k].length === 0) && d.promised.length === 0;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-stone-500">
        {t('reminders.intro', { date: formatDate(d.today, lang) })}
      </p>
      {empty && (
        <Card>
          <EmptyState icon="checkCircle">{t('reminders.empty')}</EmptyState>
        </Card>
      )}
      {SECTIONS.map(([key, icon, tone]) =>
        d[key].length === 0 ? null : (
          <Card
            key={key}
            title={`${t(`reminders.section.${key}`)} (${d[key].length})`}
            icon={icon}
            iconTone={tone}
          >
            <ul className="divide-y divide-stone-100">
              {d[key].map((r) => (
                <ReminderCard
                  key={r.id}
                  r={r}
                  onChanged={state.reload}
                  {...(extraActions && { extraActions })}
                />
              ))}
            </ul>
          </Card>
        ),
      )}
      {d.promised.length > 0 && (
        <Card
          title={`${t('reminders.section.promised')} (${d.promised.length})`}
          icon="checkCircle"
          iconTone="green"
        >
          <ul className="divide-y divide-stone-100">
            {d.promised.map((p) => (
              <PromiseItem key={p.followUpId} p={p} />
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
