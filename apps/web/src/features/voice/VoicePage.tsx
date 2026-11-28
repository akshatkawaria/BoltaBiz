import type { PostTransactionInput, VoicePlanAnswers } from '@boltabiz/shared';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { post } from '../../api/http';
import type { NewPackageSize, PlanPosted, VoiceResult } from '../../api/types';
import { SaveSizes } from './SaveSizes';
import { hrefFor } from '../../app/routes';
import { Icon } from '../../components/icons';
import {
  Badge,
  Button,
  Card,
  ErrorBanner,
  IconChip,
  PageHeader,
  Spinner,
  TXN_STYLE,
} from '../../components/ui';
import { formatMoney } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { ClarificationForm } from './ClarificationForm';
import { DraftEditor } from './DraftEditor';
import { AnswerCard } from './AnswerCard';
import { PlanPreviewPanel, ProfitBlock } from './PlanPreview';
import { PreviewPanel, type Posted } from './PreviewPanel';
import { StockCountCard } from './StockCountCard';
import { WisprGuide } from './WisprGuide';
import { addCounts, openAudit } from '../audit/auditApi';
import { navigate } from '../../app/routes';
import type { Preview, StockCountLine } from '../../api/types';

const EXAMPLES = [
  'Godown 2 mein Sharma ji se 50 bori chana aaya, har bori 50 kilo ki hai, rate 4200 rupaye quintal.',
  'Gupta Traders ko 10 bori chana bheja, total 25000 rupaye, 2000 cash mila.',
  'Godown 1 se 20 bori chana Godown 2 mein transfer karo.',
  'Godown 1 mein chana 68 bori aur cheeni 34 bori gin liya',
  'Gupta ji ne 3000 rupaye UPI se diye',
];

type Phase =
  | { kind: 'idle' }
  | { kind: 'result'; result: VoiceResult; answers: VoicePlanAnswers }
  | { kind: 'posted'; posted: Posted; newSizes: NewPackageSize[] }
  | { kind: 'planPosted'; posted: PlanPosted; newSizes: NewPackageSize[] }
  | { kind: 'manual'; draft: PostTransactionInput }
  | { kind: 'manualPreview'; preview: Preview };

/** Empty drafts for entering a transaction by hand (no AI). */
const BLANK: Record<
  'SALE' | 'PURCHASE' | 'PAYMENT_IN' | 'PAYMENT_OUT' | 'STOCK_TRANSFER',
  unknown
> = {
  SALE: { type: 'SALE', lines: [{ itemId: '', godownId: '', quantity: '', unitId: '', rate: '' }] },
  PURCHASE: {
    type: 'PURCHASE',
    lines: [{ itemId: '', godownId: '', quantity: '', unitId: '', rate: '' }],
  },
  PAYMENT_IN: { type: 'PAYMENT_IN', partyId: '', amount: '', mode: 'CASH' },
  PAYMENT_OUT: { type: 'PAYMENT_OUT', partyId: '', amount: '', mode: 'CASH' },
  STOCK_TRANSFER: {
    type: 'STOCK_TRANSFER',
    lines: [{ itemId: '', fromGodownId: '', toGodownId: '', quantity: '', unitId: '' }],
  },
};

/** The command being worked on survives a page refresh (this tab only). */
const PENDING_KEY = 'boltabiz.voice.pending';
type Pending = { text: string; extraction?: unknown; answers?: VoicePlanAnswers };
function loadPending(): Pending | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    return raw ? (JSON.parse(raw) as Pending) : null;
  } catch {
    return null;
  }
}
function savePending(p: Pending | null) {
  try {
    if (p) sessionStorage.setItem(PENDING_KEY, JSON.stringify(p));
    else sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // Storage blocked: the page still works, it just will not survive a refresh.
  }
}

/**
 * The voice entry screen. Dictation comes from Wispr Flow typing into the text box (or the
 * keyboard); this page never touches the microphone. Text → AI extraction → questions if
 * needed → server preview → explicit confirm.
 */
export function VoicePage() {
  const { t } = useI18n();
  const [text, setText] = useState(() => loadPending()?.text ?? '');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // After a refresh: the same command and answers, re-checked by the server (the earlier AI
  // reading is reused, so no new AI call; prices, stock and the confirm token are fresh).
  useEffect(() => {
    const pending = loadPending();
    if (pending?.extraction)
      void interpret({
        text: pending.text,
        extraction: pending.extraction,
        answers: pending.answers ?? { operations: [] },
      });
  }, []);
  useEffect(() => {
    if (phase.kind === 'result')
      savePending({
        text: phase.result.text,
        extraction: phase.result.extraction,
        answers: phase.answers,
      });
    else if (phase.kind === 'idle') {
      // Still restoring the saved command after a refresh: keep it until it is back.
      const saved = loadPending();
      if (!(saved?.extraction && saved.text === text)) savePending(text.trim() ? { text } : null);
    } else savePending(null);
  }, [phase, text]);

  async function interpret(body: {
    text: string;
    extraction?: unknown;
    answers?: VoicePlanAnswers;
  }) {
    setBusy(true);
    setError(null);
    try {
      const result = (await post<VoiceResult>('/voice/interpret', body)).data;
      setPhase({ kind: 'result', result, answers: body.answers ?? { operations: [] } });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (text.trim().length >= 2 && !busy) void interpret({ text: text.trim() });
  };

  // Enter keeps its normal meaning (Flow may insert line breaks); Ctrl/Cmd+Enter submits.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
  };

  // Saved: clear the box so the next dictation starts fresh instead of appending to this
  // command (which could otherwise be read, and confirmed, as the same entry again).
  const newSizes = phase.kind === 'result' ? (phase.result.newSizes ?? []) : [];
  const onPosted = (posted: Posted) => {
    setText('');
    setPhase({ kind: 'posted', posted, newSizes });
  };

  async function manualPreview(draft: PostTransactionInput) {
    setBusy(true);
    setError(null);
    try {
      const preview = (await post<Preview>('/transactions/preview', draft)).data;
      setPhase({ kind: 'manualPreview', preview });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const reset = () => {
    setPhase({ kind: 'idle' });
    setError(null);
    setText('');
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const result = phase.kind === 'result' ? phase.result : null;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('voice.title')}
        subtitle={t('voice.heroSubtitle')}
        icon="mic"
        actions={
          <a
            href={hrefFor('assistant')}
            className="border-brand-200 text-brand-800 hover:bg-brand-50 inline-flex items-center gap-1.5 rounded-full border bg-white px-3 py-1.5 text-sm font-semibold"
          >
            <Icon name="chat" size={16} />
            {t('voice.tryAssistant')}
          </a>
        }
      />
      <WisprGuide />

      <Card className="border-brand-100">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <label
            htmlFor="command"
            className="flex items-center gap-2 text-sm font-semibold text-stone-800"
          >
            <span aria-hidden className="text-brand-700">
              <Icon name="mic" size={18} />
            </span>
            {t('voice.inputLabel')}
          </label>
          {/* A plain, always-enabled textarea: Wispr Flow types into the focused field. */}
          <textarea
            id="command"
            ref={inputRef}
            autoFocus
            rows={4}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              // New words mean a new command: never leave an old preview confirmable under it.
              if (phase.kind === 'result' || phase.kind === 'posted' || phase.kind === 'planPosted')
                setPhase({ kind: 'idle' });
            }}
            onKeyDown={onKeyDown}
            placeholder={t('voice.placeholder')}
            spellCheck={false}
            autoComplete="off"
            maxLength={2000}
            className="focus:border-brand-600 min-h-32 w-full resize-y rounded-xl border border-stone-200 bg-stone-50/60 px-4 py-3 text-lg leading-relaxed text-stone-900 transition-colors placeholder:text-stone-400 focus:bg-white"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={busy || text.trim().length < 2}>
              <Icon name="sparkle" size={18} />
              {t('voice.submit')}
            </Button>
            <span className="flex items-center gap-1.5 text-xs text-stone-500">
              <Icon name="keyboard" size={14} />
              {t('voice.submitHint')}
            </span>
            <Button variant="ghost" onClick={reset} disabled={busy} className="ml-auto">
              <Icon name="x" size={16} />
              {t('voice.clear')}
            </Button>
          </div>
        </form>

        <div className="mt-5 border-t border-stone-100 pt-4">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-stone-500">
            <Icon name="quote" size={14} />
            {t('voice.examples')}
          </div>
          <div className="flex flex-wrap gap-2">
            {EXAMPLES.map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => {
                  setText(ex);
                  setPhase({ kind: 'idle' });
                  inputRef.current?.focus();
                }}
                title={ex}
                className="hover:border-brand-200 hover:bg-brand-50 hover:text-brand-800 bg-sky-50 max-w-full truncate rounded-full border border-transparent px-3 py-1.5 text-left text-xs font-medium text-sky-700 transition-colors"
              >
                {ex}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {busy && phase.kind !== 'result' && (
        <div className="bg-brand-50/70 border-brand-100 rounded-xl border px-4 py-3">
          <Spinner label={t('voice.interpreting')} />
        </div>
      )}
      {error !== null && <ErrorBanner error={error} onRetry={() => submit()} />}

      {result && (
        <>
          <div className="flex items-start gap-3 rounded-xl border border-stone-200/80 bg-white px-4 py-3 shadow-[var(--shadow-card)]">
            <IconChip name="quote" tone="blue" size="sm" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-stone-500">{t('voice.heard')}</div>
              <p className="text-base break-words text-stone-900">“{result.text}”</p>
            </div>
          </div>

          {result.aiNotes.length > 0 && (
            <div className="rounded-xl border border-peach-100 bg-peach-50 p-3 text-sm text-peach-700">
              <div className="flex items-center gap-2 font-semibold">
                <Icon name="info" size={16} />
                {t('voice.aiNotes')}
              </div>
              <ul className="list-disc pl-5">
                {result.aiNotes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </div>
          )}

          {result.status === 'UNSUPPORTED' && (
            <ErrorBanner
              error={
                new Error(
                  result.tooManySteps
                    ? t('voice.tooManySteps', {
                        steps: result.tooManySteps.steps,
                        max: result.tooManySteps.max,
                      })
                    : t('voice.unsupported'),
                )
              }
            />
          )}

          {result.status === 'NEEDS_CLARIFICATION' && (
            <ClarificationForm
              key={JSON.stringify(result.clarifications)}
              clarifications={result.clarifications}
              previous={phase.kind === 'result' ? phase.answers : { operations: [] }}
              steps={result.operationCount}
              busy={busy}
              onSubmit={(answers) =>
                void interpret({ text: result.text, extraction: result.extraction, answers })
              }
            />
          )}

          {result.status === 'READY' && result.preview && (
            <PreviewPanel
              key={result.preview.confirm?.previewToken ?? JSON.stringify(result.preview.input)}
              initial={result.preview}
              resolverWarnings={result.warnings}
              onPosted={onPosted}
              onCancel={reset}
            />
          )}

          {result.status === 'READY' && result.plan && (
            <PlanPreviewPanel
              key={result.plan.confirm?.previewToken ?? JSON.stringify(result.plan.input)}
              initial={result.plan}
              resolverWarnings={result.warnings}
              showProfit={result.question === 'PROFIT'}
              onPosted={(posted) => {
                setText('');
                setPhase({ kind: 'planPosted', posted, newSizes });
              }}
              onCancel={reset}
            />
          )}

          {result.status === 'ANSWER' && result.answer && <AnswerCard answer={result.answer} />}

          {result.status === 'STOCK_COUNT' && result.stockCount && (
            <>
              <StockCountCard lines={result.stockCount} />
              <AddToAudit lines={result.stockCount} text={result.text} />
            </>
          )}
        </>
      )}

      {phase.kind === 'manual' && (
        <DraftEditor
          key={phase.draft.type}
          initial={phase.draft}
          busy={busy}
          onPreview={(d) => void manualPreview(d)}
          onCancel={reset}
        />
      )}
      {phase.kind === 'manualPreview' && (
        <PreviewPanel
          key={phase.preview.confirm?.previewToken ?? 'manual'}
          initial={phase.preview}
          resolverWarnings={[]}
          onPosted={onPosted}
          onCancel={reset}
        />
      )}

      {phase.kind === 'idle' && (
        <Card title={t('manual.title')} icon="pencil" iconTone="peach">
          <p className="mb-3 text-sm text-stone-600">{t('manual.hint')}</p>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(BLANK) as (keyof typeof BLANK)[]).map((type) => (
              <Button
                key={type}
                variant="secondary"
                onClick={() => {
                  setError(null);
                  setPhase({
                    kind: 'manual',
                    draft: structuredClone(BLANK[type]) as PostTransactionInput,
                  });
                }}
              >
                <Icon name={TXN_STYLE[type].icon} size={16} />
                {t(`type.${type}`)}
              </Button>
            ))}
          </div>
        </Card>
      )}

      {phase.kind === 'planPosted' && (
        <Card className="border-brand-100 bg-brand-50/40">
          <div role="status" className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <IconChip name="checkCircle" tone="green" size="lg" />
              <div>
                <div className="text-brand-800 text-lg font-bold">
                  {t('plan.posted', { n: phase.posted.transactions.length })}
                </div>
                {phase.posted.replayed && (
                  <div className="text-sm text-stone-600">{t('preview.replayed')}</div>
                )}
              </div>
            </div>
            <ul className="flex flex-col gap-1.5 text-sm text-stone-700">
              {phase.posted.transactions.map((tx) => (
                <li key={tx.id} className="flex flex-wrap items-center gap-2">
                  <Badge tone={TXN_STYLE[tx.type].tone}>{t(`type.${tx.type}`)}</Badge>
                  <span className="text-xs text-stone-500">
                    {t('history.voucher', { no: tx.voucherNo })}
                  </span>
                  {tx.party?.name}
                  {tx.totalAmount !== '0.00' && (
                    <span className="font-semibold">{formatMoney(tx.totalAmount)}</span>
                  )}
                </li>
              ))}
            </ul>
            <SaveSizes sizes={phase.newSizes} />
            {phase.posted.profit.lines.length > 0 && (
              <ProfitBlock
                figures={phase.posted.profit}
                revenue={phase.posted.profit.revenue}
                purchases={phase.posted.profit.purchases}
              />
            )}
            <div className="flex flex-wrap gap-2">
              <Button onClick={reset}>
                <Icon name="mic" size={16} />
                {t('voice.newCommand')}
              </Button>
              <a
                href={hrefFor('history')}
                className="text-brand-700 inline-flex items-center px-2 text-sm font-medium underline"
              >
                {t('nav.history')}
              </a>
            </div>
          </div>
        </Card>
      )}

      {phase.kind === 'posted' && (
        <Card className="border-brand-100 bg-brand-50/40">
          <div role="status" className="flex flex-col gap-2">
            <div className="flex items-center gap-3">
              <IconChip name="checkCircle" tone="green" size="lg" />
              <div>
                <div className="text-lg font-bold text-brand-800">{t('voice.savedTitle')}</div>
                <div className="text-sm text-stone-600">
                  {t('preview.posted', { no: phase.posted.transaction.voucherNo })}
                </div>
              </div>
            </div>
            {phase.posted.replayed && (
              <div className="text-sm text-stone-600">{t('preview.replayed')}</div>
            )}
            <SaveSizes sizes={phase.newSizes} />
            <div className="flex flex-wrap items-center gap-2 text-sm text-stone-700">
              <Badge tone={TXN_STYLE[phase.posted.transaction.type].tone}>
                {t(`type.${phase.posted.transaction.type}`)}
              </Badge>
              {phase.posted.transaction.party?.name}
              {phase.posted.transaction.totalAmount !== '0.00' && (
                <span className="font-semibold">
                  {formatMoney(phase.posted.transaction.totalAmount)}
                </span>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button onClick={reset}>
                <Icon name="mic" size={16} />
                {t('voice.newCommand')}
              </Button>
              <a
                href={hrefFor('history')}
                className="text-brand-700 inline-flex items-center px-2 text-sm font-medium underline"
              >
                {t('nav.history')}
              </a>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}

/** Sends a dictated count to that godown's audit (opening one if needed), then shows it. */
function AddToAudit({ lines, text }: { lines: StockCountLine[]; text: string }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const godownIds = [...new Set(lines.map((l) => l.godown.id))];
  if (godownIds.length !== 1) return null;

  async function add() {
    setBusy(true);
    setError(null);
    try {
      const { id } = await openAudit(godownIds[0]!);
      await addCounts(
        id,
        lines.map((l) => ({ itemId: l.item.id, quantity: l.counted, unitId: l.unitId })),
        'VOICE',
        text,
      );
      navigate('audit', id);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button onClick={() => void add()} disabled={busy}>
          <Icon name="clipboard" size={16} />
          {t('audit.addToAudit')}
        </Button>
      </div>
      {error !== null && <ErrorBanner error={error} />}
    </div>
  );
}
