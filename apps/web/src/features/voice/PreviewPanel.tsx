import type { PostTransactionInput } from '@boltabiz/shared';
import { useRef, useState } from 'react';
import { post } from '../../api/http';
import type { Preview, ResolutionWarning, TransactionSummary } from '../../api/types';
import { useSession } from '../../app/session';
import { Badge, Button, Card, ErrorBanner, TableWrap, td, tdNum, th } from '../../components/ui';
import { formatMoney, formatQty, isNegative, newIdempotencyKey } from '../../lib/format';
import type { MessageKey } from '../../lib/i18n/messages';
import { useI18n } from '../../lib/i18n/useI18n';
import { DraftEditor } from './DraftEditor';

export type Posted = { transaction: TransactionSummary; replayed: boolean };

function Warnings({
  resolver,
  preview,
  effects,
}: {
  resolver: ResolutionWarning[];
  preview: Preview['warnings'];
  effects: Preview['stockEffects'];
}) {
  const { t } = useI18n();
  // Localized detail when the server sent parameters; its English message otherwise.
  const detail = (code: string, params: Record<string, string> | undefined, fallback: string) =>
    params ? t(`warningDetail.${code}` as MessageKey, params) : fallback;
  const all = [
    ...resolver.map((w) => ({ code: w.code, detail: detail(w.code, w.params, w.message) })),
    ...preview.map((w) => {
      const effect = effects.find((e) => e.godown?.id === w.godownId && e.item?.id === w.itemId);
      const unit = effect?.baseUnit ?? '';
      return {
        code: w.code,
        detail: detail(
          w.code,
          effect && {
            item: effect.item?.name ?? '',
            godown: effect.godown?.code ?? '',
            available: `${formatQty(w.available)} ${unit}`,
            required: `${formatQty(w.required)} ${unit}`,
          },
          w.message,
        ),
      };
    }),
  ];
  if (all.length === 0) return null;
  return (
    <ul className="flex flex-col gap-2">
      {all.map((w, i) => {
        const key = `warning.${w.code}` as MessageKey;
        const danger = w.code === 'INSUFFICIENT_STOCK' || w.code === 'TOTAL_MISMATCH';
        return (
          <li
            key={i}
            className={`rounded-lg border p-2 text-sm ${danger ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}
          >
            <div className="font-medium">{t(key)}</div>
            <div className="text-xs opacity-80">{w.detail}</div>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Shows what WILL happen, exactly as the server calculated it, and posts only when the user
 * presses Confirm. One Idempotency-Key per preview token, reused on retry, so a double click
 * or a flaky network can never create a duplicate.
 */
export function PreviewPanel({
  initial,
  resolverWarnings,
  onPosted,
  onCancel,
}: {
  initial: Preview;
  resolverWarnings: ResolutionWarning[];
  onPosted: (p: Posted) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const { session } = useSession();
  const [preview, setPreview] = useState(initial);
  const [warnings, setWarnings] = useState(resolverWarnings);
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const keys = useRef(new Map<string, string>());

  const tx = preview.transaction;
  const isTrade = tx.type === 'SALE' || tx.type === 'PURCHASE';

  async function repreview(draft: PostTransactionInput) {
    setBusy(true);
    setError(null);
    try {
      setPreview((await post<Preview>('/transactions/preview', draft)).data);
      setWarnings([]); // the resolver's notes described the original dictation
      setMode('view');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!preview.confirm) return;
    const token = preview.confirm.previewToken;
    const key = keys.current.get(token) ?? newIdempotencyKey();
    keys.current.set(token, key);
    setBusy(true);
    setError(null);
    try {
      const res = await post<TransactionSummary>('/transactions', preview.confirm, {
        'Idempotency-Key': key,
      });
      onPosted({
        transaction: res.data,
        replayed: res.headers.get('Idempotent-Replayed') === 'true',
      });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  if (mode === 'edit') {
    return (
      <DraftEditor
        initial={preview.input}
        busy={busy}
        onPreview={(d) => void repreview(d)}
        onCancel={() => setMode('view')}
      />
    );
  }

  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          <Badge tone="brand">{t(`type.${tx.type}`)}</Badge>
          {t('preview.title')}
        </span>
      }
    >
      <div className="flex flex-col gap-4">
        {tx.party && (
          <div className="rounded-lg bg-stone-50 p-3">
            <div className="text-xs text-stone-500">{t('preview.party')}</div>
            <div className="font-semibold">{tx.party.name}</div>
            <div className="mt-1 text-sm text-stone-700">
              {t('preview.udhaar')}: {formatMoney(tx.party.balanceBefore)} →{' '}
              <span className="font-semibold">{formatMoney(tx.party.balanceAfter)}</span>{' '}
              <span className="text-xs text-stone-500">
                ({t(`balance.${tx.party.directionAfter}`)})
              </span>
            </div>
          </div>
        )}

        {tx.lines.length > 0 && (
          <TableWrap>
            <table className="w-full">
              <thead>
                <tr>
                  <th className={th}>{t('preview.item')}</th>
                  <th className={th}>
                    {tx.type === 'STOCK_TRANSFER'
                      ? `${t('preview.fromGodown')} → ${t('preview.toGodown')}`
                      : t('preview.godown')}
                  </th>
                  <th className={`${th} text-right`}>{t('preview.quantity')}</th>
                  {isTrade && <th className={`${th} text-right`}>{t('preview.rate')}</th>}
                  {isTrade && <th className={`${th} text-right`}>{t('preview.amount')}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {tx.lines.map((l) => (
                  <tr key={l.lineNo}>
                    <td className={td}>{l.item?.name}</td>
                    <td className={td}>
                      {l.godown?.code}
                      {l.toGodown && ` → ${l.toGodown.code}`}
                    </td>
                    <td className={tdNum}>
                      {formatQty(l.quantity)} {l.unit?.code}
                    </td>
                    {isTrade && (
                      <td className={tdNum}>
                        {formatMoney(l.rate)}
                        {t('preview.perUnit', { unit: l.rateUnit?.code ?? '' })}
                      </td>
                    )}
                    {isTrade && <td className={tdNum}>{formatMoney(l.amount)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}

        {(isTrade || tx.type === 'PAYMENT_IN' || tx.type === 'PAYMENT_OUT') && (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <dt className="text-xs text-stone-500">{t('preview.totalAmount')}</dt>
              <dd className="text-lg font-semibold tabular-nums">{formatMoney(tx.totalAmount)}</dd>
            </div>
            {isTrade && (
              <>
                <div>
                  <dt className="text-xs text-stone-500">{t('preview.paid')}</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {formatMoney(tx.paidAmount)}{' '}
                    {tx.paymentMode && (
                      <span className="text-xs font-normal text-stone-500">
                        {t(`mode.${tx.paymentMode}`)}
                      </span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-stone-500">{t('preview.credit')}</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {formatMoney(tx.creditAmount)}
                  </dd>
                </div>
              </>
            )}
            {!isTrade && tx.paymentMode && (
              <div>
                <dt className="text-xs text-stone-500">{t('preview.paymentMode')}</dt>
                <dd className="text-lg font-semibold">{t(`mode.${tx.paymentMode}`)}</dd>
              </div>
            )}
          </dl>
        )}

        {preview.stockEffects.length > 0 && (
          <div>
            <h3 className="mb-1 text-sm font-semibold text-stone-700">
              {t('preview.stockEffect')}
            </h3>
            <TableWrap>
              <table className="w-full">
                <thead>
                  <tr>
                    <th className={th}>{t('preview.godown')}</th>
                    <th className={th}>{t('preview.item')}</th>
                    <th className={`${th} text-right`}>{t('preview.before')}</th>
                    <th className={`${th} text-right`}>{t('preview.after')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {preview.stockEffects.map((s, i) => (
                    <tr key={i}>
                      <td className={td}>{s.godown?.code}</td>
                      <td className={td}>{s.item?.name}</td>
                      <td className={tdNum}>
                        {formatQty(s.before)} {s.baseUnit}
                      </td>
                      <td
                        className={`${tdNum} font-semibold ${isNegative(s.after) ? 'text-red-700' : ''}`}
                      >
                        {formatQty(s.after)} {s.baseUnit}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </div>
        )}

        <Warnings resolver={warnings} preview={preview.warnings} effects={preview.stockEffects} />

        {!preview.canPost && (
          <div className="flex flex-col gap-2 rounded-lg border border-red-200 p-3">
            <p className="text-sm font-medium text-red-800">{t('preview.cannotPost')}</p>
            {session.role === 'OWNER' && tx.type !== 'PURCHASE' && (
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  aria-label={t('preview.overrideReason')}
                  placeholder={t('preview.overrideReason')}
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  className="min-w-0 flex-1 rounded-lg border border-stone-300 px-3 py-2 text-sm"
                />
                <Button
                  variant="danger"
                  disabled={busy || overrideReason.trim().length < 3}
                  onClick={() =>
                    void repreview({
                      ...preview.input,
                      negativeStockOverride: { reason: overrideReason.trim() },
                    } as PostTransactionInput)
                  }
                >
                  {t('preview.overrideApply')}
                </Button>
              </div>
            )}
          </div>
        )}

        {error !== null && <ErrorBanner error={error} />}

        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void confirm()} disabled={busy || !preview.canPost}>
            {busy ? t('preview.confirming') : t('preview.confirm')}
          </Button>
          <Button variant="secondary" onClick={() => setMode('edit')} disabled={busy}>
            {t('preview.edit')}
          </Button>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            {t('common.cancel')}
          </Button>
        </div>
      </div>
    </Card>
  );
}
