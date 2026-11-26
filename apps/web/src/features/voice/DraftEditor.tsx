import type { PostTransactionInput } from '@boltabiz/shared';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Icon } from '../../components/icons';
import { Button, Card, ErrorBanner, Spinner } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';
import { useCatalog, type Catalog } from './useCatalog';

type Draft = Record<string, unknown> & { type: PostTransactionInput['type'] };
type Line = Record<string, string | undefined>;

const inputCls =
  'w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 transition-colors hover:border-stone-400';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-stone-600">
      {label}
      {children}
    </label>
  );
}

/**
 * Edits a draft and asks the API for a new preview. Only raw inputs are edited here;
 * every amount, conversion and balance comes back from the server's preview.
 */
export function DraftEditor({
  initial,
  busy,
  onPreview,
  onCancel,
  extraParties = [],
}: {
  initial: PostTransactionInput;
  busy: boolean;
  /** Parties proposed in this plan but not created yet ("new:p1"). */
  extraParties?: { id: string; name: string }[];
  onPreview: (draft: PostTransactionInput) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const catalog = useCatalog();
  const [draft, setDraft] = useState<Draft>(() => structuredClone(initial));

  if (catalog.status === 'loading') return <Spinner label={t('common.loading')} />;
  if (catalog.status === 'error')
    return <ErrorBanner error={catalog.error} onRetry={catalog.reload} />;
  const c: Catalog = catalog.data;

  const set = (key: string, value: unknown) => setDraft((d) => ({ ...d, [key]: value }));
  const lines = (draft.lines as Line[] | undefined) ?? [];
  const setLine = (i: number, key: string, value: string) =>
    set(
      'lines',
      lines.map((l, idx) => (idx === i ? { ...l, [key]: value } : l)),
    );
  const payment = draft.payment as { amount?: string; mode?: string } | undefined;

  const unitsOf = (itemId?: string) => c.items.find((i) => i.id === itemId)?.units ?? [];
  const isTrade = draft.type === 'SALE' || draft.type === 'PURCHASE';
  const isPayment = draft.type === 'PAYMENT_IN' || draft.type === 'PAYMENT_OUT';
  const isTransfer = draft.type === 'STOCK_TRANSFER';
  const roles =
    draft.type === 'SALE' || draft.type === 'PAYMENT_IN'
      ? ['CUSTOMER', 'BOTH']
      : ['SUPPLIER', 'BOTH'];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const out: Record<string, unknown> = { ...draft };
    if (isTrade && (!payment?.amount || !payment.mode)) delete out.payment;
    if (!out.partyId) delete out.partyId;
    if (Array.isArray(out.lines))
      out.lines = (out.lines as Line[]).map((l) => {
        if (l.unitSize?.trim()) return l;
        const { unitSize: _unused, ...rest } = l;
        return rest;
      });
    onPreview(out as PostTransactionInput);
  };

  const godownSelect = (value: string | undefined, onChange: (v: string) => void) => (
    <select className={inputCls} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('common.choose')}</option>
      {c.godowns.map((g) => (
        <option key={g.id} value={g.id}>
          {g.code} · {g.name}
        </option>
      ))}
    </select>
  );

  return (
    <Card title={t('preview.edit')} icon="pencil" iconTone="peach">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {(isTrade || isPayment) && (
          <Field label={t('preview.party')}>
            <select
              className={inputCls}
              value={(draft.partyId as string) ?? ''}
              onChange={(e) => set('partyId', e.target.value)}
            >
              <option value="">
                {draft.type === 'SALE' ? t('preview.walkIn') : t('common.choose')}
              </option>
              {extraParties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({t('plan.newBadge')})
                </option>
              ))}
              {c.parties
                .filter((p) => roles.includes(p.type))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </Field>
        )}

        {lines.map((line, i) => (
          <fieldset
            key={i}
            className="grid grid-cols-2 gap-3 rounded-xl border border-stone-200 bg-stone-50/60 p-3 sm:grid-cols-3 lg:grid-cols-6"
          >
            <Field label={t('preview.item')}>
              <select
                className={inputCls}
                value={line.itemId ?? ''}
                onChange={(e) => {
                  // A new product brings its own units: default to its bag unit.
                  const next = c.items.find((it) => it.id === e.target.value);
                  const unit =
                    next?.units.find((u) => !u.isBase && u.code !== 'quintal')?.unitId ??
                    next?.baseUnitId ??
                    '';
                  set(
                    'lines',
                    lines.map((l, idx) =>
                      idx === i
                        ? { ...l, itemId: e.target.value, unitId: unit, rateUnitId: unit }
                        : l,
                    ),
                  );
                }}
              >
                <option value="">{t('common.choose')}</option>
                {c.items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name}
                  </option>
                ))}
              </select>
            </Field>
            {isTransfer ? (
              <>
                <Field label={t('preview.fromGodown')}>
                  {godownSelect(line.fromGodownId, (v) => setLine(i, 'fromGodownId', v))}
                </Field>
                <Field label={t('preview.toGodown')}>
                  {godownSelect(line.toGodownId, (v) => setLine(i, 'toGodownId', v))}
                </Field>
              </>
            ) : (
              <Field label={t('preview.godown')}>
                {godownSelect(line.godownId, (v) => setLine(i, 'godownId', v))}
              </Field>
            )}
            <Field label={t('preview.quantity')}>
              <input
                className={inputCls}
                inputMode="decimal"
                value={line.quantity ?? ''}
                onChange={(e) => setLine(i, 'quantity', e.target.value)}
              />
            </Field>
            <Field label={t('preview.unit')}>
              <select
                className={inputCls}
                value={line.unitId ?? ''}
                onChange={(e) => setLine(i, 'unitId', e.target.value)}
              >
                {unitsOf(line.itemId).map((u) => (
                  <option key={u.unitId} value={u.unitId}>
                    {u.code}
                  </option>
                ))}
              </select>
            </Field>
            {line.unitSize !== undefined && (
              <Field label={t('preview.unitSize')}>
                <input
                  className={inputCls}
                  inputMode="decimal"
                  value={line.unitSize ?? ''}
                  onChange={(e) => setLine(i, 'unitSize', e.target.value)}
                />
              </Field>
            )}
            {isTrade && (
              <>
                <Field label={t('preview.rate')}>
                  <input
                    className={inputCls}
                    inputMode="decimal"
                    value={line.rate ?? ''}
                    onChange={(e) => setLine(i, 'rate', e.target.value)}
                  />
                </Field>
                <Field label={t('preview.rateUnit')}>
                  <select
                    className={inputCls}
                    value={line.rateUnitId ?? line.unitId ?? ''}
                    onChange={(e) => setLine(i, 'rateUnitId', e.target.value)}
                  >
                    {unitsOf(line.itemId).map((u) => (
                      <option key={u.unitId} value={u.unitId}>
                        {u.code}
                      </option>
                    ))}
                  </select>
                </Field>
              </>
            )}
          </fieldset>
        ))}

        {(isTrade || isPayment) && (
          <div className="grid grid-cols-2 gap-3 sm:max-w-md">
            <Field label={isTrade ? t('preview.paid') : t('preview.amount')}>
              <input
                className={inputCls}
                inputMode="decimal"
                value={isTrade ? (payment?.amount ?? '') : ((draft.amount as string) ?? '')}
                onChange={(e) =>
                  isTrade
                    ? set('payment', { ...payment, amount: e.target.value })
                    : set('amount', e.target.value)
                }
              />
            </Field>
            <Field label={t('preview.paymentMode')}>
              <select
                className={inputCls}
                value={isTrade ? (payment?.mode ?? '') : ((draft.mode as string) ?? '')}
                onChange={(e) =>
                  isTrade
                    ? set('payment', { ...payment, mode: e.target.value })
                    : set('mode', e.target.value)
                }
              >
                <option value="">{isTrade ? t('preview.noPayment') : t('common.choose')}</option>
                {(['CASH', 'UPI', 'BANK'] as const).map((m) => (
                  <option key={m} value={m}>
                    {t(`mode.${m}`)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}

        <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-4">
          <Button type="submit" disabled={busy}>
            <Icon name="sparkle" size={16} />
            {t('preview.previewAgain')}
          </Button>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
