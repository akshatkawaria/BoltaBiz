import type { TransactionSummary } from '../../api/types';
import { Badge } from '../../components/ui';
import { formatDateTime, formatMoney, formatQty } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';

export function TransactionList({ rows }: { rows: TransactionSummary[] }) {
  const { t, lang } = useI18n();
  if (rows.length === 0) return <p className="text-sm text-stone-500">{t('history.empty')}</p>;
  return (
    <ul className="divide-y divide-stone-100">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={r.type === 'SALE' ? 'green' : r.type === 'PURCHASE' ? 'brand' : 'stone'}>
                {t(`type.${r.type}`)}
              </Badge>
              {r.status === 'VOID' && <Badge tone="red">{t('history.voided')}</Badge>}
              <span className="text-xs text-stone-500">
                {t('history.voucher', { no: r.voucherNo })} · {formatDateTime(r.occurredAt, lang)}
              </span>
            </div>
            <div className="mt-1 font-medium text-stone-900">
              {r.party?.name ?? (r.type === 'SALE' ? t('preview.walkIn') : '')}
            </div>
            {r.items && r.items.length > 0 && (
              <div className="text-sm text-stone-600">
                {r.items.map((i) => `${i.item.name} ${formatQty(i.quantity)} ${i.unit}`).join(', ')}
              </div>
            )}
          </div>
          {r.totalAmount !== '0.00' && (
            <div
              className={`text-right tabular-nums ${r.status === 'VOID' ? 'text-stone-400 line-through' : ''}`}
            >
              <div className="font-semibold">{formatMoney(r.totalAmount)}</div>
              {r.creditAmount !== '0.00' && (
                <div className="text-xs text-amber-800">
                  {t('preview.credit')} {formatMoney(r.creditAmount)}
                </div>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
