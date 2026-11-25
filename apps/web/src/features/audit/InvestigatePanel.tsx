import { get, qs } from '../../api/http';
import type { Movement } from '../../api/types';
import { Badge, ErrorBanner, Spinner } from '../../components/ui';
import { formatDateTime, formatQty } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';

/**
 * Purchases, sales, transfers and earlier adjustments for one product in the audited godown,
 * since the previous approved audit, via the existing stock-card endpoint.
 */
export function InvestigatePanel({
  itemId,
  itemName,
  godownId,
  since,
}: {
  itemId: string;
  itemName: string;
  godownId: string;
  since: string | null;
}) {
  const { t, lang } = useI18n();
  const state = useAsync(
    (signal) =>
      get<Movement[]>(
        `/inventory/movements${qs({ itemId, godownId, from: since, limit: 30 })}`,
        signal,
      ).then((r) => r.data),
    [itemId, godownId, since],
  );
  return (
    <div className="rounded-lg border border-stone-200 bg-stone-50 p-3">
      <div className="mb-2 text-sm font-medium">
        {t('audit.history', { item: itemName })}
        {since && (
          <span className="ml-2 text-xs text-stone-500">
            {t('audit.historySince', { date: formatDateTime(since, lang) })}
          </span>
        )}
      </div>
      {state.status === 'loading' && <Spinner label={t('common.loading')} />}
      {state.status === 'error' && <ErrorBanner error={state.error} onRetry={state.reload} />}
      {state.data && state.data.length === 0 && (
        <p className="text-sm text-stone-500">{t('audit.historyEmpty')}</p>
      )}
      {state.data && state.data.length > 0 && (
        <ul className="divide-y divide-stone-200 text-sm">
          {state.data.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <span className="flex flex-wrap items-center gap-2">
                <Badge
                  tone={
                    m.transaction.type === 'SALE'
                      ? 'green'
                      : m.transaction.type === 'PURCHASE'
                        ? 'brand'
                        : 'stone'
                  }
                >
                  {t(`type.${m.transaction.type}`)}
                </Badge>
                {m.transaction.status === 'VOID' && <Badge tone="red">{t('history.voided')}</Badge>}
                <span className="text-xs text-stone-500">
                  {t('history.voucher', { no: m.transaction.voucherNo })} ·{' '}
                  {formatDateTime(m.occurredAt, lang)}
                </span>
                {m.transaction.party && <span>{m.transaction.party.name}</span>}
              </span>
              <span
                className={`tabular-nums font-medium ${m.quantityBase.startsWith('-') ? 'text-red-700' : 'text-green-800'}`}
              >
                {m.quantityBase.startsWith('-') ? '' : '+'}
                {formatQty(m.quantityBase)} {m.baseUnit}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
