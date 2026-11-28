import type { PostTransactionInput } from '@boltabiz/shared';
import { useRef, useState } from 'react';
import { post } from '../../api/http';
import type {
  PlanInput,
  PlanPosted,
  PlanPreview,
  ProfitFigures,
  ResolutionWarning,
} from '../../api/types';
import { Icon } from '../../components/icons';
import {
  Badge,
  Button,
  Card,
  ErrorBanner,
  IconChip,
  TableWrap,
  td,
  tdNum,
  th,
  TXN_STYLE,
} from '../../components/ui';
import {
  formatInUnit,
  formatMoney,
  formatQty,
  isNegative,
  newIdempotencyKey,
} from '../../lib/format';
import type { MessageKey } from '../../lib/i18n/messages';
import { useI18n } from '../../lib/i18n/useI18n';
import { DraftEditor } from './DraftEditor';

/** Money figure with a label, used in the plan summary. */
function Figure({
  label,
  value,
  tone = 'stone',
}: {
  label: string;
  value: string;
  tone?: 'stone' | 'green' | 'red' | 'peach' | 'blue';
}) {
  const colour = {
    stone: 'bg-stone-50 text-stone-900',
    green: 'bg-brand-50 text-brand-800',
    red: 'bg-red-50 text-red-700',
    peach: 'bg-peach-50 text-peach-700',
    blue: 'bg-sky-50 text-sky-700',
  }[tone];
  return (
    <div className={`rounded-xl p-3 ${colour}`}>
      <dt className="text-xs text-stone-500">{label}</dt>
      <dd className="text-lg font-bold tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * Gross profit and the figures kept apart from it. Shared by the plan preview and by the
 * answer to "aaj kitna profit hua?".
 */
export function ProfitBlock({
  figures,
  revenue,
  purchases,
  costLines,
}: {
  figures: ProfitFigures;
  revenue: string;
  purchases: string;
  costLines?: { key: string; text: string }[];
}) {
  const { t, lang } = useI18n();
  const name = (i: { name: string; nameHi: string | null }) =>
    lang === 'hi' && i.nameHi ? i.nameHi : i.name;
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Figure label={t('plan.purchases')} value={formatMoney(purchases)} tone="blue" />
        <Figure label={t('plan.revenue')} value={formatMoney(revenue)} tone="green" />
        <Figure label={t('plan.cogs')} value={formatMoney(figures.costOfGoodsSold)} tone="peach" />
        <Figure
          label={t('plan.grossProfit')}
          value={figures.grossProfit === null ? '—' : formatMoney(figures.grossProfit)}
          tone={figures.grossProfit !== null && isNegative(figures.grossProfit) ? 'red' : 'green'}
        />
      </dl>
      {costLines && costLines.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-stone-600">
          {costLines.map((l) => (
            <li key={l.key} className="tabular-nums">
              {l.text}
            </li>
          ))}
        </ul>
      )}
      {!figures.complete && (
        <p className="border-peach-100 bg-peach-50 text-peach-700 rounded-xl border p-3 text-sm">
          {t('plan.missingCost', { items: figures.missingCost.map(name).join(', ') })}
          <br />
          {t('plan.profitPartial', { amount: figures.profitOnCostedSales })}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Figure label={t('plan.cashReceived')} value={formatMoney(figures.cashReceived)} />
        <Figure label={t('plan.cashPaid')} value={formatMoney(figures.cashPaid)} />
        <Figure label={t('plan.udhaarGiven')} value={formatMoney(figures.udhaarGiven)} />
        <Figure label={t('plan.udhaarTaken')} value={formatMoney(figures.udhaarTaken)} />
      </dl>
      <p className="flex items-start gap-2 text-xs text-stone-500">
        <Icon name="info" size={14} className="mt-0.5 shrink-0" />
        <span>
          {t('plan.profitNote')} {t('plan.basis')}
        </span>
      </p>
      <p className="flex items-start gap-2 text-xs text-stone-600">
        <Icon name="info" size={14} className="mt-0.5 shrink-0" />
        <span>{t('plan.grossVsNet')}</span>
      </p>
    </div>
  );
}

/**
 * The whole plan from one dictated command: every step, the parties to be added, stock after
 * each step and overall, and the summary. Nothing is saved until "Confirm all", which posts
 * every step in one database transaction with one Idempotency-Key per previewed plan.
 */
export function PlanPreviewPanel({
  initial,
  resolverWarnings,
  showProfit,
  onPosted,
  onCancel,
}: {
  initial: PlanPreview;
  resolverWarnings: ResolutionWarning[];
  showProfit: boolean;
  onPosted: (posted: PlanPosted) => void;
  onCancel: () => void;
}) {
  const { t, lang } = useI18n();
  const [plan, setPlan] = useState(initial);
  const [warnings, setWarnings] = useState(resolverWarnings);
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const keys = useRef(new Map<string, string>());

  const name = (i: { name: string; nameHi: string | null } | null) =>
    i ? (lang === 'hi' && i.nameHi ? i.nameHi : i.name) : '';
  const newParties = plan.newParties.map((p) => ({ id: `new:${p.ref}`, name: p.name }));

  async function repreview(input: PlanInput) {
    setBusy(true);
    setError(null);
    try {
      setPlan((await post<PlanPreview>('/plans/preview', input)).data);
      setWarnings([]); // the resolver's notes described the original dictation
      setEditing(null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  /** Drops one step (e.g. a sentence said twice) and any new party only it used. */
  async function removeStep(index: number) {
    const operations = plan.input.operations.filter((_, i) => i !== index);
    const used = new Set(
      operations.flatMap((o) =>
        'partyId' in o && typeof o.partyId === 'string' ? [o.partyId] : [],
      ),
    );
    await repreview({
      ...plan.input,
      operations,
      newParties: plan.input.newParties.filter((p) => used.has(`new:${p.ref}`)),
    });
  }

  async function confirm() {
    if (!plan.confirm) return;
    const token = plan.confirm.previewToken;
    const key = keys.current.get(token) ?? newIdempotencyKey();
    keys.current.set(token, key);
    setBusy(true);
    setError(null);
    try {
      const res = await post<PlanPosted>('/plans', plan.confirm, { 'Idempotency-Key': key });
      onPosted(res.data);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  if (editing !== null) {
    return (
      <DraftEditor
        initial={plan.input.operations[editing]!}
        extraParties={newParties}
        busy={busy}
        onPreview={(d: PostTransactionInput) =>
          void repreview({
            ...plan.input,
            operations: plan.input.operations.map((o, i) => (i === editing ? d : o)),
          })
        }
        onCancel={() => setEditing(null)}
      />
    );
  }

  const warningsOf = (step: number) =>
    warnings.filter((w) => (w.operationIndex ?? 0) === step && w.code !== 'NEW_PARTY');
  // Only localized details: the server's English message would repeat the headline.
  const detail = (w: ResolutionWarning) =>
    w.params ? t(`warningDetail.${w.code}` as MessageKey, w.params) : '';

  return (
    <Card
      className="border-brand-100"
      icon="clipboard"
      title={
        <span className="flex flex-wrap items-center gap-2">
          {t('plan.title')}
          <Badge tone="blue">{t('plan.steps', { n: plan.operations.length })}</Badge>
        </span>
      }
    >
      <div className="flex flex-col gap-5">
        {plan.newParties.length > 0 && (
          <div className="rounded-xl border border-sky-100 bg-sky-50/60 p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-sky-700">
              <Icon name="plus" size={16} />
              {t('plan.newParties')}
            </div>
            <ul className="flex flex-wrap gap-2">
              {plan.newParties.map((p) => (
                <li key={p.ref} className="rounded-full bg-white px-3 py-1 text-sm">
                  <span className="font-semibold">{p.name}</span>{' '}
                  <span className="text-stone-500">· {t(`plan.type.${p.type}`)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <ol className="flex flex-col gap-4">
          {plan.operations.map((op) => {
            const style = TXN_STYLE[op.type];
            const isTrade = op.type === 'SALE' || op.type === 'PURCHASE';
            return (
              <li key={op.index} className="rounded-xl border border-stone-200 p-3 sm:p-4">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <IconChip name={style.icon} tone={style.tone} size="sm" />
                  <span className="text-xs font-bold tracking-wide text-stone-500 uppercase">
                    {t('plan.step', { n: op.index + 1 })}
                  </span>
                  <Badge tone={style.tone}>{t(`type.${op.type}`)}</Badge>
                  {op.party && (
                    <span className="font-semibold text-stone-900">
                      {op.party.name}
                      {op.party.isNew && (
                        <span className="ml-1.5">
                          <Badge tone="blue">{t('plan.newBadge')}</Badge>
                        </span>
                      )}
                    </span>
                  )}
                  <span className="ml-auto text-base font-bold tabular-nums">
                    {formatMoney(op.totalAmount)}
                  </span>
                </div>

                {op.lines.length > 0 && (
                  <TableWrap>
                    <table className="w-full">
                      <thead>
                        <tr>
                          <th className={th}>{t('preview.item')}</th>
                          <th className={th}>
                            {op.type === 'STOCK_TRANSFER'
                              ? `${t('preview.fromGodown')} → ${t('preview.toGodown')}`
                              : t('preview.godown')}
                          </th>
                          <th className={`${th} text-right`}>{t('preview.quantity')}</th>
                          {isTrade && <th className={`${th} text-right`}>{t('preview.rate')}</th>}
                          {isTrade && <th className={`${th} text-right`}>{t('preview.amount')}</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {op.lines.map((l) => (
                          <tr key={l.lineNo}>
                            <td className={`${td} font-semibold text-stone-900`}>{name(l.item)}</td>
                            <td className={td}>
                              {l.godown?.code}
                              {l.toGodown && ` → ${l.toGodown.code}`}
                            </td>
                            <td className={tdNum}>
                              <div className="font-semibold">
                                {formatInUnit(l.quantity, l.unit?.code ?? '', l.packages)}
                              </div>
                              <div className="text-xs text-stone-500">
                                {formatQty(l.quantityBase)} {l.baseUnit}
                                {l.unitSize &&
                                  l.unit?.code !== l.baseUnit &&
                                  ` · ${t('plan.bagSize', {
                                    size: formatQty(l.unitSize),
                                    base: l.baseUnit ?? '',
                                    unit: l.unit?.code ?? '',
                                  })}`}
                              </div>
                            </td>
                            {isTrade && (
                              <td className={tdNum}>
                                {l.rate && formatMoney(l.rate)}
                                {t('preview.perUnit', { unit: l.rateUnit?.code ?? '' })}
                              </td>
                            )}
                            {isTrade && (
                              <td className={`${tdNum} font-semibold`}>{formatMoney(l.amount)}</td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}

                {(isTrade || op.type === 'PAYMENT_IN' || op.type === 'PAYMENT_OUT') && (
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-stone-600">
                    <span>
                      {t('preview.paid')}:{' '}
                      <b className="tabular-nums">{formatMoney(op.paidAmount)}</b>
                      {op.paymentMode && ` (${t(`mode.${op.paymentMode}`)})`}
                    </span>
                    {isTrade && (
                      <span className="text-peach-700">
                        {t('preview.credit')}:{' '}
                        <b className="tabular-nums">{formatMoney(op.creditAmount)}</b>
                      </span>
                    )}
                    {op.party && (
                      <span>
                        {t('preview.udhaar')}: {formatMoney(op.party.balanceBefore)} →{' '}
                        <b>{formatMoney(op.party.balanceAfter)}</b>{' '}
                        <span className="text-xs">({t(`balance.${op.party.directionAfter}`)})</span>
                      </span>
                    )}
                  </div>
                )}

                {(warningsOf(op.index).length > 0 || op.warnings.length > 0) && (
                  <ul className="mt-2 flex flex-col gap-1.5">
                    {op.warnings.map((w, i) => (
                      <li
                        key={`s${i}`}
                        className="flex items-start gap-2 rounded-lg border border-red-100 bg-red-50 p-2 text-sm text-red-800"
                      >
                        <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
                        {w.message}
                      </li>
                    ))}
                    {warningsOf(op.index).map((w, i) => (
                      <li
                        key={`w${i}`}
                        className="border-peach-100 bg-peach-50 text-peach-700 flex items-start gap-2 rounded-lg border p-2 text-sm"
                      >
                        <Icon name="info" size={16} className="mt-0.5 shrink-0" />
                        <span>
                          <b>{t(`warning.${w.code}` as MessageKey)}</b>{' '}
                          <span className="text-xs">{detail(w)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-2 flex flex-wrap gap-1">
                  <Button variant="ghost" onClick={() => setEditing(op.index)} disabled={busy}>
                    <Icon name="pencil" size={16} />
                    {t('plan.editStep')}
                  </Button>
                  {plan.operations.length > 1 && (
                    <Button
                      variant="ghost"
                      onClick={() => void removeStep(op.index)}
                      disabled={busy}
                    >
                      <Icon name="trash" size={16} />
                      {t('plan.removeStep')}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>

        {plan.stockEffects.length > 0 && (
          <div>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-stone-700">
              <Icon name="box" size={16} className="text-brand-700" />
              {t('plan.stockAfter')}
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
                  {plan.stockEffects.map((s, i) => (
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

        <div className="flex flex-col gap-3 rounded-xl bg-stone-50/70 p-3 sm:p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-stone-700">
            <Icon name="rupee" size={16} className="text-brand-700" />
            {t('plan.summary')}
          </h3>
          {showProfit ? (
            <ProfitBlock
              figures={plan.summary}
              revenue={plan.summary.sales}
              purchases={plan.summary.purchases}
              costLines={plan.summary.soldLines
                .filter((l) => l.costOfGoods !== null)
                .map((l, i) => ({
                  key: String(i),
                  text: t('plan.costLine', {
                    step: l.step,
                    qty: formatQty(l.quantityBase),
                    base: l.baseUnit ?? '',
                    cost: l.costPerBase ?? '',
                    // "step 1" (earlier in this command) or "#12" (a posted voucher).
                    source: /^step \d+$/.test(l.costSource ?? '')
                      ? t('plan.step', { n: (l.costSource ?? '').slice(5) })
                      : (l.costSource ?? ''),
                    total: l.costOfGoods ?? '',
                  }),
                }))}
            />
          ) : (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Figure
                label={t('plan.purchases')}
                value={formatMoney(plan.summary.purchases)}
                tone="blue"
              />
              <Figure
                label={t('plan.sales')}
                value={formatMoney(plan.summary.sales)}
                tone="green"
              />
              <Figure
                label={t('plan.cashReceived')}
                value={formatMoney(plan.summary.cashReceived)}
              />
              <Figure label={t('plan.udhaarGiven')} value={formatMoney(plan.summary.udhaarGiven)} />
            </dl>
          )}
          {plan.summary.remaining.map((r, i) => (
            <p key={i} className="text-sm text-stone-700">
              {t('plan.remaining')} ({name(r.item)}):{' '}
              <b className="tabular-nums">
                {formatInUnit(r.remainingInUnit, r.unit?.code ?? '', r.remainingPackages)} /{' '}
                {formatQty(r.remainingBase)} {r.baseUnit}
              </b>
            </p>
          ))}
        </div>

        {!plan.canPost && (
          <p className="flex items-center gap-2 rounded-xl border border-red-100 bg-red-50 p-3 text-sm font-semibold text-red-800">
            <Icon name="alert" size={16} />
            {t('plan.cannotPost')}
          </p>
        )}

        {error !== null && <ErrorBanner error={error} />}

        <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-4">
          <Button
            onClick={() => void confirm()}
            disabled={busy || !plan.canPost}
            className="min-h-11 px-5 text-base"
          >
            <Icon name="check" size={18} />
            {busy ? t('plan.confirming') : t('plan.confirmAll')}
          </Button>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            {t('common.cancel')}
          </Button>
        </div>
      </div>
    </Card>
  );
}
