import type { PlanPreview, Preview } from '../../api/types';
import { Icon } from '../../components/icons';
import { Badge, Button, TXN_STYLE } from '../../components/ui';
import { formatInUnit, formatMoney, formatQty } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { ProfitBlock } from '../voice/PlanPreview';

type Op = PlanPreview['operations'][number] | (Preview['transaction'] & { index?: number });

/**
 * The entry waiting for confirmation, inside the conversation: every quantity, rate and total.
 * Only the current preview can be confirmed (the server checks its plan id); an older card is
 * shown as out of date with its buttons disabled.
 */
export function AssistantPreviewCard({
  kind,
  view,
  canPost,
  current,
  busy,
  onConfirm,
  onCancel,
}: {
  kind: 'plan' | 'transaction';
  view: unknown;
  canPost: boolean;
  current: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t, lang } = useI18n();
  const plan = kind === 'plan' ? (view as PlanPreview) : null;
  const single = kind === 'transaction' ? (view as Preview) : null;
  const ops: Op[] = plan ? plan.operations : single ? [single.transaction] : [];
  const stock = plan?.stockEffects ?? single?.stockEffects ?? [];
  const name = (i: { name: string; nameHi: string | null } | null) =>
    i ? (lang === 'hi' && i.nameHi ? i.nameHi : i.name) : '';

  return (
    <div
      className={`flex flex-col gap-3 rounded-2xl border bg-white p-3 sm:p-4 ${current ? 'border-brand-200 shadow-sm' : 'border-stone-200 opacity-70'}`}
    >
      <div className="flex items-center gap-2 text-sm font-bold text-stone-800">
        <Icon name="clipboard" size={16} />
        {t('assistant.previewTitle')}
        {!current && <Badge tone="stone">{t('assistant.stale')}</Badge>}
      </div>
      <ol className="flex flex-col gap-2">
        {ops.map((o, i) => (
          <li key={i} className="rounded-xl bg-stone-50 p-2.5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {ops.length > 1 && (
                <span className="text-xs font-semibold text-stone-500">
                  {t('plan.step', { n: i + 1 })}
                </span>
              )}
              <Badge tone={TXN_STYLE[o.type].tone}>{t(`type.${o.type}`)}</Badge>
              <span className="font-semibold text-stone-900">
                {o.party?.name ?? t('preview.walkIn')}
              </span>
              {o.party && 'isNew' in o.party && o.party.isNew && (
                <Badge tone="amber">{t('assistant.newParty')}</Badge>
              )}
            </div>
            <ul className="mt-1.5 flex flex-col gap-1">
              {o.lines.map((l, j) => (
                <li key={j} className="text-sm text-stone-700">
                  <span className="font-medium text-stone-900">{name(l.item)}</span>{' '}
                  {formatInUnit(l.quantity, l.unit?.code ?? '', l.packages)}
                  {'unitSize' in l && l.unitSize && l.unit?.code !== l.baseUnit && (
                    <span className="text-stone-500">
                      {' '}
                      ({formatQty(l.unitSize)} {l.baseUnit}/{l.unit?.code})
                    </span>
                  )}
                  {l.rate && (
                    <>
                      {' · '}
                      {formatMoney(l.rate)}/{l.rateUnit?.code ?? l.unit?.code}
                    </>
                  )}
                  {l.amount !== '0.00' && (
                    <>
                      {' '}
                      {' = '}
                      <span className="font-semibold">{formatMoney(l.amount)}</span>
                    </>
                  )}
                  <span className="text-stone-500">
                    {' · '}
                    {l.godown?.code}
                    {l.toGodown && ` → ${l.toGodown.code}`}
                  </span>
                </li>
              ))}
            </ul>
            {o.totalAmount !== '0.00' && (
              <div className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-stone-600">
                <span className="font-semibold text-stone-900">
                  {t('assistant.total')}: {formatMoney(o.totalAmount)}
                </span>
                {o.paidAmount !== '0.00' && (
                  <span>
                    {t('assistant.paid')}: {formatMoney(o.paidAmount)}
                    {o.paymentMode && ` (${t(`mode.${o.paymentMode}`)})`}
                  </span>
                )}
                {o.creditAmount !== '0.00' && (
                  <span className="text-peach-700 font-semibold">
                    {t('assistant.udhaar')}: {formatMoney(o.creditAmount)}
                  </span>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      {stock.length > 0 && (
        <div className="text-xs text-stone-600">
          <span className="font-semibold">{t('assistant.stockAfter')}: </span>
          {stock
            .map(
              (s) => `${s.godown?.code} ${s.item?.name} ${formatQty(s.after)} ${s.baseUnit ?? ''}`,
            )
            .join(' · ')}
        </div>
      )}
      {plan && plan.summary.soldLines.length > 0 && (
        <ProfitBlock
          figures={plan.summary}
          revenue={plan.summary.sales}
          purchases={plan.summary.purchases}
        />
      )}
      {!canPost && (
        <p className="flex items-start gap-2 rounded-xl bg-red-50 p-2 text-sm text-red-800">
          <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
          {t('assistant.cannotPost')}
        </p>
      )}
      {current && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={onConfirm} disabled={busy || !canPost}>
            <Icon name="check" size={16} />
            {t('assistant.confirm')}
          </Button>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {t('assistant.cancel')}
          </Button>
        </div>
      )}
    </div>
  );
}
