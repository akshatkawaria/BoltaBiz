import { useState } from 'react';
import { post } from '../../api/http';
import { Button, ErrorBanner, pillClass } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';
import type { ContactChannel, UdhaarSide } from './types';

const input =
  'w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 transition-colors hover:border-stone-400';

const ACTIONS = [
  'CONTACTED',
  'PROMISED',
  'PAYMENT_RECEIVED',
  'NO_RESPONSE',
  'FOLLOW_UP_LATER',
] as const;
type Action = (typeof ACTIONS)[number];
const CHANNELS: ContactChannel[] = ['CALL', 'VISIT', 'WHATSAPP', 'SMS', 'OTHER'];

/** Owner/staff: record what happened (contacted, promise, payment received, no response, later). */
export function FollowUpForm({
  partyId,
  side,
  reminderId,
  billId,
  onDone,
  onCancel,
}: {
  partyId: string;
  side: UdhaarSide;
  reminderId?: string;
  billId?: string;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  const [action, setAction] = useState<Action>('CONTACTED');
  const [channel, setChannel] = useState<ContactChannel>('CALL');
  const [promisedDate, setPromisedDate] = useState('');
  const [promisedAmount, setPromisedAmount] = useState('');
  const [followUpOn, setFollowUpOn] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const missing =
    (action === 'PROMISED' && !promisedDate) || (action === 'FOLLOW_UP_LATER' && !followUpOn);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await post('/udhaar/reminders/follow-ups', {
        partyId,
        side,
        action,
        channel,
        ...(reminderId && { reminderId }),
        ...(billId && { billId }),
        ...(action === 'PROMISED' && { promisedDate }),
        ...(action === 'PROMISED' && promisedAmount && { promisedAmount }),
        ...(action === 'FOLLOW_UP_LATER' && { followUpOn }),
        ...(note.trim() && { note: note.trim() }),
      });
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-stone-50 p-3">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('followUp.what')}>
        {ACTIONS.map((a) => (
          <button
            key={a}
            type="button"
            role="radio"
            aria-checked={action === a}
            className={pillClass(action === a)}
            onClick={() => setAction(a)}
          >
            {t(`followUp.action.${a}`)}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-stone-500">
          {t('followUp.channel')}
          <select
            className={input}
            value={channel}
            onChange={(e) => setChannel(e.target.value as ContactChannel)}
          >
            {CHANNELS.map((c) => (
              <option key={c} value={c}>
                {t(`followUp.channel.${c}`)}
              </option>
            ))}
          </select>
        </label>
        {action === 'PROMISED' && (
          <>
            <label className="flex flex-col gap-1 text-xs text-stone-500">
              {t('followUp.promisedDate')}
              <input
                className={input}
                type="date"
                value={promisedDate}
                onChange={(e) => setPromisedDate(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-stone-500">
              {t('followUp.promisedAmount')}
              <input
                className={input}
                inputMode="decimal"
                value={promisedAmount}
                onChange={(e) => setPromisedAmount(e.target.value.replace(/[^0-9.]/g, ''))}
              />
            </label>
          </>
        )}
        {action === 'FOLLOW_UP_LATER' && (
          <label className="flex flex-col gap-1 text-xs text-stone-500">
            {t('followUp.followUpOn')}
            <input
              className={input}
              type="date"
              value={followUpOn}
              onChange={(e) => setFollowUpOn(e.target.value)}
            />
          </label>
        )}
        <label className="flex flex-col gap-1 text-xs text-stone-500 sm:col-span-2">
          {t('followUp.note')}
          <input
            className={input}
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
      </div>
      {action === 'PAYMENT_RECEIVED' && (
        <p className="text-xs text-stone-500">{t('followUp.paymentNote')}</p>
      )}
      {error !== null && <ErrorBanner error={error} />}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || missing} onClick={() => void save()}>
          {t('followUp.save')}
        </Button>
        {onCancel && (
          <Button variant="secondary" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        )}
      </div>
    </div>
  );
}
