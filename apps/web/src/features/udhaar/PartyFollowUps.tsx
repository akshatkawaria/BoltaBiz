import { useState } from 'react';
import { get } from '../../api/http';
import { Badge, Button, Card, EmptyState, ErrorBanner, Spinner } from '../../components/ui';
import { formatDateTime, formatMoney } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';
import { FollowUpForm } from './FollowUpForm';
import { formatDate } from './format';
import type { ReminderHistory, UdhaarSide } from './types';

/** A party's follow-ups (who did what, promised dates) and reminder history. */
export function PartyFollowUps({
  partyId,
  side,
  refreshKey,
  onChanged,
}: {
  partyId: string;
  side: UdhaarSide;
  refreshKey?: number;
  onChanged: () => void;
}) {
  const { t, lang } = useI18n();
  const [adding, setAdding] = useState(false);
  const state = useAsync(
    (signal) =>
      get<ReminderHistory>(`/udhaar/reminders/history/${partyId}`, signal).then((r) => r.data),
    [partyId, refreshKey],
  );
  return (
    <Card
      title={t('followUp.title')}
      icon="clipboard"
      actions={
        !adding && (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            {t('reminders.record')}
          </Button>
        )
      }
    >
      {adding && (
        <div className="mb-3">
          <FollowUpForm
            partyId={partyId}
            side={side}
            onDone={() => {
              setAdding(false);
              state.reload();
              onChanged();
            }}
            onCancel={() => setAdding(false)}
          />
        </div>
      )}
      {state.status === 'error' && <ErrorBanner error={state.error} onRetry={state.reload} />}
      {state.status === 'loading' && !state.data && <Spinner label={t('common.loading')} />}
      {state.data && state.data.followUps.length === 0 && (
        <EmptyState icon="clipboard">{t('followUp.none')}</EmptyState>
      )}
      {state.data && state.data.followUps.length > 0 && (
        <ul className="flex flex-col divide-y divide-stone-100">
          {state.data.followUps.map((f) => (
            <li key={f.id} className="py-2.5 text-sm">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge
                  tone={
                    f.action === 'PROMISED'
                      ? 'green'
                      : f.action === 'NO_RESPONSE'
                        ? 'red'
                        : f.action.startsWith('WHATSAPP')
                          ? 'blue'
                          : 'stone'
                  }
                >
                  {t(`followUp.action.${f.action}`)}
                </Badge>
                {f.channel && (
                  <span className="text-xs text-stone-500">
                    {t(`followUp.channel.${f.channel}`)}
                  </span>
                )}
                <span className="text-xs text-stone-500">
                  {formatDateTime(f.createdAt, lang)} · {f.by}
                </span>
              </div>
              <div className="mt-0.5 text-xs text-stone-600">
                {[
                  f.promisedDate &&
                    t('reminders.promisedOn', { date: formatDate(f.promisedDate, lang) }),
                  f.promisedAmount && formatMoney(f.promisedAmount),
                  f.followUpOn && t('followUp.until', { date: formatDate(f.followUpOn, lang) }),
                  f.billVoucherNo && `#${f.billVoucherNo}`,
                  t('followUp.outstandingThen', { amount: formatMoney(f.outstanding) }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
              {f.note && <div className="mt-0.5 text-stone-700">{f.note}</div>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
