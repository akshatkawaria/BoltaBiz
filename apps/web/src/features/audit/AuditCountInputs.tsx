import type { VoicePlanAnswers } from '@boltabiz/shared';
import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { post } from '../../api/http';
import type { AuditView, VoiceResult } from '../../api/types';
import { Icon } from '../../components/icons';
import { Button, Card, ErrorBanner, Spinner } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';
import { ClarificationForm } from '../voice/ClarificationForm';
import { StockCountCard } from '../voice/StockCountCard';
import { useCatalog } from '../voice/useCatalog';
import { addCounts } from './auditApi';

/**
 * Dictated counts go through the same Wispr Flow textarea pattern and Gemini pipeline as other
 * commands, with this audit's godown as the default. Nothing is added until the user presses
 * "add these counts".
 */
export function VoiceCount({
  audit,
  onAdded,
}: {
  audit: AuditView;
  onAdded: (v: AuditView) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [result, setResult] = useState<VoiceResult | null>(null);
  const [answers, setAnswers] = useState<VoicePlanAnswers>({ operations: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const context = { godownId: audit.godown.id };

  async function interpret(body: object) {
    setBusy(true);
    setError(null);
    try {
      setResult((await post<VoiceResult>('/voice/interpret', { ...body, context })).data);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (text.trim().length >= 2 && !busy) {
      setAnswers({ operations: [] });
      void interpret({ text: text.trim() });
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
  };

  const counts = result?.status === 'STOCK_COUNT' ? (result.stockCount ?? []) : [];
  const here = counts.filter((c) => c.godown.id === audit.godown.id);
  const elsewhere = counts.find((c) => c.godown.id !== audit.godown.id);

  async function add() {
    setBusy(true);
    setError(null);
    try {
      const view = await addCounts(
        audit.id,
        here.map((c) => ({ itemId: c.item.id, quantity: c.counted, unitId: c.unitId })),
        'VOICE',
        result?.text,
      );
      setResult(null);
      setText('');
      onAdded(view);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t('audit.voiceTitle')} icon="mic">
      <form onSubmit={submit} className="flex flex-col gap-2">
        <label htmlFor="audit-command" className="text-sm text-stone-600">
          {t('audit.voiceHint')}
        </label>
        <textarea
          id="audit-command"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          spellCheck={false}
          autoComplete="off"
          className="focus:border-brand-600 w-full resize-y rounded-xl border border-stone-200 bg-stone-50/60 px-3 py-2 text-base transition-colors focus:bg-white"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={busy || text.trim().length < 2}>
            <Icon name="sparkle" size={16} />
            {t('voice.submit')}
          </Button>
          <span className="text-xs text-stone-500">{t('voice.submitHint')}</span>
        </div>
      </form>

      <div className="mt-3 flex flex-col gap-3">
        {busy && <Spinner label={t('voice.interpreting')} />}
        {error !== null && <ErrorBanner error={error} />}
        {result && result.status !== 'STOCK_COUNT' && result.status !== 'NEEDS_CLARIFICATION' && (
          <p className="text-sm text-peach-700">{t('audit.notCount')}</p>
        )}
        {result?.status === 'NEEDS_CLARIFICATION' && result.intent === 'STOCK_COUNT' && (
          <ClarificationForm
            key={JSON.stringify(result.clarifications)}
            clarifications={result.clarifications}
            previous={answers}
            busy={busy}
            onSubmit={(next) => {
              setAnswers(next);
              void interpret({ text: result.text, extraction: result.extraction, answers: next });
            }}
          />
        )}
        {result?.status === 'NEEDS_CLARIFICATION' && result.intent !== 'STOCK_COUNT' && (
          <p className="text-sm text-peach-700">{t('audit.notCount')}</p>
        )}
        {counts.length > 0 && (
          <>
            <StockCountCard lines={counts} />
            {elsewhere && (
              <p className="text-sm text-peach-700">
                {t('audit.voiceOtherGodown', {
                  godown: elsewhere.godown.code,
                  current: audit.godown.code,
                })}
              </p>
            )}
            {here.length > 0 && (
              <div>
                <Button onClick={() => void add()} disabled={busy}>
                  <Icon name="plus" size={16} />
                  {t('audit.voiceAdd')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

export function ManualCount({
  audit,
  onAdded,
}: {
  audit: AuditView;
  onAdded: (v: AuditView) => void;
}) {
  const { t } = useI18n();
  const catalog = useCatalog();
  const [itemId, setItemId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const item = catalog.data?.items.find((i) => i.id === itemId);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onAdded(await addCounts(audit.id, [{ itemId, unitId, quantity: quantity.trim() }]));
      setQuantity('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const cls = 'rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm';
  return (
    <Card title={t('audit.manualTitle')} icon="keyboard" iconTone="blue">
      {catalog.status === 'error' && <ErrorBanner error={catalog.error} onRetry={catalog.reload} />}
      <form
        onSubmit={(e) => void submit(e)}
        className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
      >
        <select
          aria-label={t('preview.item')}
          className={cls}
          value={itemId}
          onChange={(e) => {
            setItemId(e.target.value);
            const next = catalog.data?.items.find((i) => i.id === e.target.value);
            setUnitId(
              next?.units.find((u) => !u.isBase && u.code !== 'quintal')?.unitId ??
                next?.baseUnitId ??
                '',
            );
          }}
        >
          <option value="">{t('common.choose')}</option>
          {catalog.data?.items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </select>
        <input
          aria-label={t('preview.quantity')}
          inputMode="decimal"
          placeholder={t('preview.quantity')}
          className={cls}
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
        <select
          aria-label={t('preview.unit')}
          className={cls}
          value={unitId}
          onChange={(e) => setUnitId(e.target.value)}
        >
          {item?.units.map((u) => (
            <option key={u.unitId} value={u.unitId}>
              {u.code}
            </option>
          ))}
        </select>
        <Button
          type="submit"
          disabled={busy || !itemId || !unitId || quantity.trim() === ''}
          className="whitespace-nowrap sm:col-span-3 sm:justify-self-start xl:col-span-1"
        >
          <Icon name="plus" size={16} />
          {t('audit.addCount')}
        </Button>
      </form>
      {error !== null && (
        <div className="mt-2">
          <ErrorBanner error={error} />
        </div>
      )}
    </Card>
  );
}
