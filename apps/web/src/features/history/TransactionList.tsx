import { useState, type FormEvent } from 'react';
import { post } from '../../api/http';
import type { TransactionSummary } from '../../api/types';
import { Icon } from '../../components/icons';
import { Badge, Button, EmptyState, ErrorBanner, IconChip, TXN_STYLE } from '../../components/ui';
import { formatDateTime, formatInUnit, formatMoney } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';

/** Audit corrections are made by a new stock audit, not by voiding. */
const VOIDABLE = (r: TransactionSummary) => r.status === 'POSTED' && r.type !== 'STOCK_ADJUSTMENT';

/**
 * Posted entries; with `onVoided`, the owner can void one (the server appends a reversal, so
 * stock and udhaar are restored and nothing is deleted).
 */
export function TransactionList({
  rows,
  onVoided,
}: {
  rows: TransactionSummary[];
  onVoided?: () => void;
}) {
  const { t, lang } = useI18n();
  const [voiding, setVoiding] = useState<string | null>(null);
  if (rows.length === 0) return <EmptyState icon="receipt">{t('history.empty')}</EmptyState>;
  return (
    <ul className="-mx-2 flex flex-col">
      {rows.map((r) => {
        const style = TXN_STYLE[r.type];
        const voided = r.status === 'VOID';
        return (
          <li key={r.id} className="rounded-xl px-2 py-3 transition-colors hover:bg-stone-50">
            <div className="flex items-start gap-3">
              <IconChip name={style.icon} tone={voided ? 'stone' : style.tone} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Badge tone={style.tone}>{t(`type.${r.type}`)}</Badge>
                  {voided && <Badge tone="red">{t('history.voided')}</Badge>}
                  <span className="text-xs text-stone-500">
                    {t('history.voucher', { no: r.voucherNo })} ·{' '}
                    {formatDateTime(r.occurredAt, lang)}
                  </span>
                </div>
                <div className="mt-1 truncate font-semibold text-stone-900">
                  {r.party?.name ?? (r.type === 'SALE' ? t('preview.walkIn') : '')}
                </div>
                {r.items && r.items.length > 0 && (
                  <div className="truncate text-sm text-stone-500">
                    {r.items
                      .map((i) => `${i.item.name} ${formatInUnit(i.quantity, i.unit, i.packages)}`)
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
              {onVoided && VOIDABLE(r) && voiding !== r.id && (
                <button
                  type="button"
                  onClick={() => setVoiding(r.id)}
                  aria-label={t('history.voidEntry', { no: r.voucherNo })}
                  title={t('history.void')}
                  className="-mr-1 shrink-0 rounded-lg p-1.5 text-stone-400 hover:bg-red-50 hover:text-red-700"
                >
                  <Icon name="trash" size={16} />
                </button>
              )}
            </div>
            {voiding === r.id && onVoided && (
              <VoidForm
                row={r}
                onCancel={() => setVoiding(null)}
                onDone={() => {
                  setVoiding(null);
                  onVoided();
                }}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

function VoidForm({
  row,
  onCancel,
  onDone,
}: {
  row: TransactionSummary;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post(`/transactions/${row.id}/void`, { reason: reason.trim() });
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="mt-3 flex flex-col gap-2 rounded-xl border border-red-100 bg-red-50/60 p-3"
    >
      <label className="flex flex-col gap-1 text-sm font-medium text-stone-700">
        {t('history.voidReason', { no: row.voucherNo })}
        <input
          autoFocus
          value={reason}
          maxLength={300}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t('history.voidReasonPlaceholder')}
          className="min-w-0 rounded-xl border border-stone-300 bg-white px-3 py-2 text-base focus:border-red-600"
        />
      </label>
      <p className="flex items-start gap-2 text-xs text-stone-600">
        <Icon name="info" size={14} className="mt-0.5 shrink-0" />
        {t('history.voidHint')}
      </p>
      {error !== null && <ErrorBanner error={error} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="danger" disabled={busy || reason.trim().length < 3}>
          <Icon name="trash" size={16} />
          {busy ? t('common.loading') : t('history.voidConfirm')}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
          {t('history.keep')}
        </Button>
      </div>
    </form>
  );
}
