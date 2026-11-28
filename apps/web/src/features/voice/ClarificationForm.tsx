import type { VoicePlanAnswers } from '@boltabiz/shared';
import { parsePackageSizeAnswer, parseSaleGodownAnswer } from '@boltabiz/shared/answers';
import { NEW_PARTY_OPTION } from '@boltabiz/shared/constants';
import { useState, type FormEvent } from 'react';
import type { Clarification } from '../../api/types';
import { Icon } from '../../components/icons';
import { Button, Card } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';

type OpAnswer = NonNullable<VoicePlanAnswers['operations']>[number];
type LineAnswer = NonNullable<OpAnswer['lines']>[number];

const LINE_KEY: Partial<Record<Clarification['field'], keyof LineAnswer>> = {
  item: 'itemId',
  godown: 'godownId',
  toGodown: 'toGodownId',
  unit: 'unitId',
  quantity: 'quantity',
  // A godown split that does not add up: the user enters the correct total.
  allocation: 'quantity',
};

export const keyOf = (c: Clarification) =>
  `${c.operationIndex ?? 0}:${c.field}:${c.lineIndex ?? '-'}:${c.allocationIndex ?? '-'}`;
const nameKeyOf = (c: Clarification) => `${keyOf(c)}:name`;
/** One answer per place a plan-level question applies to. */
export const targetKeyOf = (c: Clarification, t: { operationIndex: number; lineIndex: number }) =>
  `${keyOf(c)}@${t.operationIndex}:${t.lineIndex}`;
const PLAN_LINE_KEY: Partial<Record<Clarification['field'], keyof LineAnswer>> = {
  godown: 'godownId',
  unitSize: 'unitSize',
  item: 'itemId',
};

/**
 * Turns the user's choices into the API's per-step `answers`, merged with earlier answers.
 * Choosing "add new party" sends `newParty` (and a corrected name, if typed).
 */
export function toAnswers(
  clarifications: Clarification[],
  values: Record<string, string>,
  previous: VoicePlanAnswers,
): VoicePlanAnswers {
  const operations: OpAnswer[] = (previous.operations ?? []).map((o) => ({
    ...o,
    lines: o.lines?.map((l) => ({ ...l })),
  }));
  for (const c of clarifications) {
    // A plan-level question ("which godown for both sales?", "how heavy is one bori?") is
    // answered at every place it applies to.
    const planKey = c.appliesTo && PLAN_LINE_KEY[c.field];
    if (c.appliesTo && planKey) {
      for (const target of c.appliesTo) {
        const v = values[targetKeyOf(c, target)]?.trim();
        if (!v) continue;
        while (operations.length <= target.operationIndex) operations.push({});
        const op = operations[target.operationIndex]!;
        const lines = (op.lines ??= []);
        while (lines.length <= target.lineIndex) lines.push({});
        lines[target.lineIndex] = { ...lines[target.lineIndex], [planKey]: v };
      }
      continue;
    }
    const value = values[keyOf(c)]?.trim();
    if (!value) continue;
    const i = c.operationIndex ?? 0;
    while (operations.length <= i) operations.push({});
    const next = operations[i]!;
    if (c.field === 'party') {
      if (value === NEW_PARTY_OPTION) {
        next.newParty = true;
        delete next.partyId;
        const name = values[nameKeyOf(c)]?.trim();
        if (name) next.newPartyName = name;
      } else {
        next.partyId = value;
        delete next.newParty;
        delete next.newPartyName;
      }
    } else if (c.field === 'paymentMode') next.paymentMode = value as OpAnswer['paymentMode'];
    else if (c.field === 'paymentAmount') next.paymentAmount = value;
    else if (c.field === 'date') next.daysAgo = value;
    else if (c.lineIndex !== undefined) {
      const lines = (next.lines ??= []);
      while (lines.length <= c.lineIndex) lines.push({});
      const line: LineAnswer = { ...lines[c.lineIndex] };
      if (c.field === 'rate') {
        // With options the question is "which unit is the price in"; without, the rate itself.
        if (c.options.length > 0) line.rateUnitId = value;
        else line.rate = value;
      } else if (c.field === 'allocation' && c.options.length > 0) {
        // "Where do the remaining bori go?"
        line.remainderGodownId = value;
      } else if (c.field === 'godown' && c.allocationIndex !== undefined) {
        const splits = [...(line.allocations ?? [])];
        while (splits.length <= c.allocationIndex) splits.push({});
        splits[c.allocationIndex] = { godownId: value };
        line.allocations = splits;
      } else {
        const key = LINE_KEY[c.field];
        if (key) (line as Record<string, unknown>)[key] = value;
      }
      lines[c.lineIndex] = line;
    }
  }
  return { operations };
}

export function ClarificationForm({
  clarifications,
  previous,
  busy,
  steps,
  onSubmit,
}: {
  clarifications: Clarification[];
  previous: VoicePlanAnswers;
  busy: boolean;
  /** How many steps the command has; step headings are shown when more than one. */
  steps?: number;
  onSubmit: (answers: VoicePlanAnswers) => void;
}) {
  const { t } = useI18n();
  const [values, setValues] = useState<Record<string, string>>({});
  const complete = clarifications.every((c) =>
    c.appliesTo
      ? c.appliesTo.every((target) => values[targetKeyOf(c, target)]?.trim())
      : values[keyOf(c)]?.trim(),
  );
  const set = (key: string, value: string) => setValues((v) => ({ ...v, [key]: value }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(toAnswers(clarifications, values, previous));
  };

  const question = (c: Clarification) => {
    const vars = { field: t(`field.${c.field}`), mention: c.mention ?? '', ...c.params };
    if (c.field === 'rate' && c.reason === 'AMBIGUOUS') return t('clarify.rateUnit', vars);
    if (c.field === 'rate' && c.reason === 'MISSING' && c.params?.unit)
      return t('clarify.rateMissing', vars);
    if (c.field === 'paymentAmount' && c.reason === 'NOT_EXACT' && c.params?.paid)
      return t('clarify.overpaid', vars);
    if (c.field === 'allocation' && c.reason === 'MISMATCH' && c.params?.quantity === '?')
      return t('clarify.totalCheck', vars);
    if (c.field === 'allocation' && c.reason === 'MISMATCH' && c.params?.remaining)
      return t('clarify.remainder', vars);
    if (c.field === 'date')
      return t(c.reason === 'TOO_OLD' ? 'clarify.dateTooOld' : 'clarify.date', vars);
    return t(`clarify.${c.reason}`, vars);
  };
  const optionLabel = (c: Clarification, o: { id: string; label: string }) =>
    o.id === NEW_PARTY_OPTION
      ? t('clarify.newParty', { name: o.label })
      : c.field === 'paymentMode'
        ? t(`mode.${o.id as 'CASH'}`)
        : o.label;

  const planLevel = clarifications.filter((c) => c.appliesTo);
  const byStep = new Map<number, Clarification[]>();
  for (const c of clarifications.filter((x) => !x.appliesTo)) {
    const i = c.operationIndex ?? 0;
    byStep.set(i, [...(byStep.get(i) ?? []), c]);
  }
  const showSteps = (steps ?? 1) > 1;

  return (
    <Card title={t('voice.clarifyTitle')} icon="info" iconTone="peach">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {planLevel.length > 0 && (
          <fieldset className="flex flex-col gap-3">
            {showSteps && (
              <legend className="mb-1 text-xs font-bold tracking-wide text-stone-500 uppercase">
                {t('clarify.wholePlan')}
              </legend>
            )}
            {planLevel.map((c) =>
              c.field === 'godown' ? (
                <SaleSourceQuestion key={keyOf(c)} c={c} values={values} setValues={setValues} />
              ) : c.field === 'unitSize' ? (
                <PackageSizeQuestion key={keyOf(c)} c={c} values={values} setValues={setValues} />
              ) : (
                <SharedChoice
                  key={keyOf(c)}
                  c={c}
                  values={values}
                  setValues={setValues}
                  label={question(c)}
                />
              ),
            )}
          </fieldset>
        )}
        {[...byStep].map(([step, list]) => (
          <fieldset key={step} className="flex flex-col gap-3">
            {showSteps && (
              <legend className="mb-1 text-xs font-bold tracking-wide text-stone-500 uppercase">
                {t('clarify.step', { n: step + 1 })}
              </legend>
            )}
            {list.map((c) => {
              const id = `clarify-${keyOf(c)}`;
              const value = values[keyOf(c)] ?? '';
              const newOption = c.options.find((o) => o.id === NEW_PARTY_OPTION);
              return (
                <div key={keyOf(c)} className="bg-peach-50/60 flex flex-col gap-1.5 rounded-xl p-3">
                  <label htmlFor={id} className="text-sm font-semibold text-stone-800">
                    {c.lineIndex !== undefined && (
                      <span className="mr-2 rounded-full bg-white px-2 py-0.5 text-xs text-stone-500">
                        {t('clarify.line', { n: c.lineIndex + 1 })}
                        {c.allocationIndex !== undefined &&
                          ` · ${t('clarify.allocation', { n: c.allocationIndex + 1 })}`}
                      </span>
                    )}
                    {question(c)}
                  </label>
                  {c.options.length > 0 ? (
                    <select
                      id={id}
                      value={value}
                      onChange={(e) => {
                        set(keyOf(c), e.target.value);
                        if (e.target.value === NEW_PARTY_OPTION && newOption)
                          set(`${keyOf(c)}:name`, values[`${keyOf(c)}:name`] ?? newOption.label);
                      }}
                      className="rounded-xl border border-stone-300 bg-white px-3 py-2"
                    >
                      <option value="">{t('common.choose')}</option>
                      {c.options.map((o) => (
                        <option key={o.id} value={o.id}>
                          {optionLabel(c, o)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={id}
                      inputMode={c.field === 'date' ? 'numeric' : 'decimal'}
                      value={value}
                      onChange={(e) => set(keyOf(c), e.target.value)}
                      className="rounded-xl border border-stone-300 bg-white px-3 py-2"
                    />
                  )}
                  {value === NEW_PARTY_OPTION && (
                    <label className="flex flex-col gap-1 text-xs font-medium text-stone-600">
                      {t('clarify.newPartyName')}
                      <input
                        value={values[`${keyOf(c)}:name`] ?? ''}
                        onChange={(e) => set(`${keyOf(c)}:name`, e.target.value)}
                        maxLength={120}
                        className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                      />
                    </label>
                  )}
                </div>
              );
            })}
          </fieldset>
        ))}
        <div>
          <Button type="submit" disabled={busy || !complete}>
            {t('voice.clarifySubmit')}
            <Icon name="check" size={16} />
          </Button>
        </div>
      </form>
    </Card>
  );
}

type QuestionProps = {
  c: Clarification;
  values: Record<string, string>;
  setValues: (update: (v: Record<string, string>) => Record<string, string>) => void;
};

const stepsOf = (c: Clarification) =>
  [...new Set((c.appliesTo ?? []).map((a) => a.operationIndex + 1))].join(', ');

/**
 * "Ek bori chawal ka weight kitna hai?" or "30 kilo wali ya 50 kilo wali?": asked once for
 * every step with the same goods. Answer by tapping a size or naturally ("pachaas kilo ki",
 * "doosri wali").
 */
function PackageSizeQuestion({ c, values, setValues }: QuestionProps) {
  const { t, lang } = useI18n();
  const [said, setSaid] = useState('');
  const targets = c.appliesTo ?? [];
  const current = targets[0] ? values[targetKeyOf(c, targets[0])] : undefined;
  const choose = (kg: string) =>
    setValues((v) => ({
      ...v,
      ...Object.fromEntries(targets.map((target) => [targetKeyOf(c, target), kg])),
    }));
  const item = (lang === 'hi' ? c.params?.itemHi : c.params?.item) ?? '';
  const vars = { ...c.params, item, unit: c.params?.unit ?? '', base: c.params?.base ?? 'kg' };
  const id = `clarify-${keyOf(c)}`;
  const offered = c.options.map((o) => o.id);
  return (
    <div className="bg-peach-50/60 flex flex-col gap-2 rounded-xl p-3">
      <label htmlFor={id} className="text-sm font-semibold text-stone-800">
        {t(c.reason === 'AMBIGUOUS' ? 'clarify.sizeWhich' : 'clarify.sizeMissing', vars)}
      </label>
      {c.options.length > 0 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('field.unitSize')}>
          {c.options.map((o) => (
            <button
              key={o.id}
              type="button"
              aria-pressed={current === o.id}
              onClick={() => choose(o.id)}
              className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
                current === o.id
                  ? 'border-brand-600 bg-brand-50 text-brand-800'
                  : 'border-stone-300 bg-white text-stone-700'
              }`}
            >
              {t('clarify.sizeOption', { size: o.id, base: vars.base, unit: vars.unit })}
            </button>
          ))}
        </div>
      )}
      <input
        id={id}
        value={said}
        placeholder={t(c.options.length > 0 ? 'clarify.sizeSayWhich' : 'clarify.sizeSay')}
        onChange={(e) => {
          setSaid(e.target.value);
          const kg = parsePackageSizeAnswer(e.target.value, offered);
          if (kg) choose(kg);
        }}
        className="rounded-xl border border-stone-300 bg-white px-3 py-2"
      />
      {current && (
        <p className="text-brand-800 text-sm font-semibold">
          {t('clarify.sizeUnderstood', { size: current, base: vars.base, unit: vars.unit })}
        </p>
      )}
      {targets.length > 1 && (
        <p className="text-xs text-stone-500">
          {t('clarify.appliesToSteps', { steps: stepsOf(c) })}
        </p>
      )}
    </div>
  );
}

/**
 * ONE question for several sales whose godown was not said: "Advik aur Akshat ki dono sales ek
 * hi godown se hongi ya alag-alag godowns se?" Answer by choosing, or naturally ("dono Godown 1
 * se", "Advik ki G1 se aur Akshat ki G2 se").
 */
function SaleSourceQuestion({ c, values, setValues }: QuestionProps) {
  const { t } = useI18n();
  const targets = c.appliesTo ?? [];
  const [said, setSaid] = useState('');
  const [mode, setMode] = useState<'same' | 'different'>('same');
  const partyOf = (target: (typeof targets)[number]) => target.party || t('preview.walkIn');
  const names = [...new Set(targets.map(partyOf))];
  const parties =
    names.length > 1
      ? `${names.slice(0, -1).join(', ')} ${t('common.and')} ${names.at(-1)}`
      : names[0];
  const godowns = c.options.map((o) => {
    const [code = '', name = ''] = o.label.split(' · ');
    return { id: o.id, code, name };
  });
  const setAll = (map: Record<string, string>) => setValues((v) => ({ ...v, ...map }));
  const sameValue = targets[0] ? (values[targetKeyOf(c, targets[0])] ?? '') : '';
  const id = `clarify-${keyOf(c)}`;
  const select = (value: string, onChange: (v: string) => void, label: string, sid: string) => (
    <label htmlFor={sid} className="flex flex-col gap-1 text-xs font-medium text-stone-600">
      {label}
      <select
        id={sid}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
      >
        <option value="">{t('common.choose')}</option>
        {c.options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="bg-peach-50/60 flex flex-col gap-2 rounded-xl p-3">
      <label htmlFor={id} className="text-sm font-semibold text-stone-800">
        {t('clarify.saleSources', { parties: parties ?? '', count: String(names.length) })}
      </label>
      <input
        id={id}
        value={said}
        placeholder={t('clarify.saleSourcesSay')}
        onChange={(e) => {
          setSaid(e.target.value);
          const parsed = parseSaleGodownAnswer(
            e.target.value,
            godowns,
            targets.map((target) => ({ key: targetKeyOf(c, target), party: target.party ?? null })),
          );
          if (!parsed) return;
          setAll(parsed);
          setMode(new Set(Object.values(parsed)).size > 1 ? 'different' : 'same');
        }}
        className="rounded-xl border border-stone-300 bg-white px-3 py-2"
      />
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('field.godown')}>
        {(['same', 'different'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            onClick={() => setMode(m)}
            className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
              mode === m
                ? 'border-brand-600 bg-brand-50 text-brand-800'
                : 'border-stone-300 bg-white text-stone-700'
            }`}
          >
            {t(m === 'same' ? 'clarify.sameGodown' : 'clarify.differentGodowns')}
          </button>
        ))}
      </div>
      {mode === 'same'
        ? select(
            sameValue,
            (v) => setAll(Object.fromEntries(targets.map((target) => [targetKeyOf(c, target), v]))),
            t('clarify.allSalesFrom'),
            `${id}-same`,
          )
        : targets.map((target) =>
            select(
              values[targetKeyOf(c, target)] ?? '',
              (v) => setAll({ [targetKeyOf(c, target)]: v }),
              t('clarify.saleFrom', {
                party: partyOf(target),
                step: String(target.operationIndex + 1),
              }),
              `${id}-${target.operationIndex}-${target.lineIndex}`,
            ),
          )}
    </div>
  );
}

/** Any other question shared by several steps (e.g. which product "rice" is): one choice for all. */
function SharedChoice({ c, values, setValues, label }: QuestionProps & { label: string }) {
  const { t } = useI18n();
  const targets = c.appliesTo ?? [];
  const id = `clarify-${keyOf(c)}`;
  const value = targets[0] ? (values[targetKeyOf(c, targets[0])] ?? '') : '';
  return (
    <div className="bg-peach-50/60 flex flex-col gap-1.5 rounded-xl p-3">
      <label htmlFor={id} className="text-sm font-semibold text-stone-800">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) =>
          setValues((v) => ({
            ...v,
            ...Object.fromEntries(
              targets.map((target) => [targetKeyOf(c, target), e.target.value]),
            ),
          }))
        }
        className="rounded-xl border border-stone-300 bg-white px-3 py-2"
      >
        <option value="">{t('common.choose')}</option>
        {c.options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <p className="text-xs text-stone-500">{t('clarify.appliesToSteps', { steps: stepsOf(c) })}</p>
    </div>
  );
}
