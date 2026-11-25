import type { TransactionSummary } from '../../api/types';
import { Badge, EmptyState, IconChip, TXN_STYLE } from '../../components/ui';
import { formatDateTime, formatMoney, formatQty } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';

export function TransactionList({ rows }: { rows: TransactionSummary[] }) {
  const { t, lang } = useI18n();
  if (rows.length === 0) return <EmptyState icon="receipt">{t('history.empty')}</EmptyState>;
  return (
    <ul className="-mx-2 flex flex-col">
      {rows.map((r) => {
        const style = TXN_STYLE[r.type];
        const voided = r.status === 'VOID';
        return (
          <li
            key={r.id}
            className="flex items-start gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-stone-50"
          >
            <IconChip name={style.icon} tone={voided ? 'stone' : style.tone} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Badge tone={style.tone}>{t(`type.${r.type}`)}</Badge>
                {voided && <Badge tone="red">{t('history.voided')}</Badge>}
                <span className="text-xs text-stone-500">
                  {t('history.voucher', { no: r.voucherNo })} · {formatDateTime(r.occurredAt, lang)}
                </span>
              </div>
              <div className="mt-1 truncate font-semibold text-stone-900">
                {r.party?.name ?? (r.type === 'SALE' ? t('preview.walkIn') : '')}
              </div>
              {r.items && r.items.length > 0 && (
                <div className="truncate text-sm text-stone-500">
                  {r.items
                    .map((i) => `${i.item.name} ${formatQty(i.quantity)} ${i.unit}`)
                    .join(', ')}
                </div>
              )}
            </div>
            {r.totalAmount !== '0.00' && (
              <div
                className={`shrink-0 text-right tabular-nums ${voided ? 'text-stone-400 line-through' : ''}`}
              >
                <div className="text-base font-bold text-stone-900">
                  {formatMoney(r.totalAmount)}
                </div>
                {r.creditAmount !== '0.00' && (
                  <div className="text-peach-700 mt-0.5 text-xs font-semibold">
                    {t('preview.credit')} {formatMoney(r.creditAmount)}
                  </div>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
