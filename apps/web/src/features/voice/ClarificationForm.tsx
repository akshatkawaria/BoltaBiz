import type { VoicePlanAnswers } from '@boltabiz/shared';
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
  const complete = clarifications.every((c) => values[keyOf(c)]?.trim());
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

  const byStep = new Map<number, Clarification[]>();
  for (const c of clarifications) {
    const i = c.operationIndex ?? 0;
    byStep.set(i, [...(byStep.get(i) ?? []), c]);
  }
  const showSteps = (steps ?? 1) > 1;

  return (
    <Card title={t('voice.clarifyTitle')} icon="info" iconTone="peach">
      <form onSubmit={submit} className="flex flex-col gap-4">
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
