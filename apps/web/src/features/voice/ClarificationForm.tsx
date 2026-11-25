import type { VoiceAnswers } from '@boltabiz/shared';
import { useState, type FormEvent } from 'react';
import type { Clarification } from '../../api/types';
import { Icon } from '../../components/icons';
import { Button, Card } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';

type LineAnswer = NonNullable<VoiceAnswers['lines']>[number];

const LINE_KEY: Partial<Record<Clarification['field'], keyof LineAnswer>> = {
  item: 'itemId',
  godown: 'godownId',
  toGodown: 'toGodownId',
  unit: 'unitId',
  quantity: 'quantity',
};

const keyOf = (c: Clarification) => `${c.field}:${c.lineIndex ?? '-'}`;

/** Turns the user's choices into the API's `answers` shape, merged with earlier answers. */
export function toAnswers(
  clarifications: Clarification[],
  values: Record<string, string>,
  previous: VoiceAnswers,
): VoiceAnswers {
  const next: VoiceAnswers = { ...previous, lines: [...(previous.lines ?? [])] };
  for (const c of clarifications) {
    const value = values[keyOf(c)]?.trim();
    if (!value) continue;
    if (c.field === 'party') next.partyId = value;
    else if (c.field === 'paymentMode') next.paymentMode = value as VoiceAnswers['paymentMode'];
    else if (c.field === 'paymentAmount') next.paymentAmount = value;
    else if (c.lineIndex !== undefined) {
      const lines = next.lines!;
      while (lines.length <= c.lineIndex) lines.push({});
      const line = { ...lines[c.lineIndex] };
      if (c.field === 'rate') {
        // With options the question is "which unit is the price in"; without, the rate itself.
        if (c.options.length > 0) line.rateUnitId = value;
        else line.rate = value;
      } else {
        const key = LINE_KEY[c.field];
        if (key) line[key] = value;
      }
      lines[c.lineIndex] = line;
    }
  }
  return next;
}

export function ClarificationForm({
  clarifications,
  previous,
  busy,
  onSubmit,
}: {
  clarifications: Clarification[];
  previous: VoiceAnswers;
  busy: boolean;
  onSubmit: (answers: VoiceAnswers) => void;
}) {
  const { t } = useI18n();
  const [values, setValues] = useState<Record<string, string>>({});
  const complete = clarifications.every((c) => values[keyOf(c)]?.trim());

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(toAnswers(clarifications, values, previous));
  };

  return (
    <Card title={t('voice.clarifyTitle')} icon="info" iconTone="peach">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {clarifications.map((c) => {
          const id = `clarify-${keyOf(c)}`;
          const fieldName = t(`field.${c.field}`);
          return (
            <div key={keyOf(c)} className="flex flex-col gap-1.5 rounded-xl bg-peach-50/60 p-3">
              <label htmlFor={id} className="text-sm font-semibold text-stone-800">
                {c.lineIndex !== undefined && (
                  <span className="mr-2 rounded-full bg-white px-2 py-0.5 text-xs text-stone-500">
                    {t('clarify.line', { n: c.lineIndex + 1 })}
                  </span>
                )}
                {t(`clarify.${c.reason}`, { field: fieldName, mention: c.mention ?? '' })}
              </label>
              {c.options.length > 0 ? (
                <select
                  id={id}
                  value={values[keyOf(c)] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [keyOf(c)]: e.target.value }))}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2"
                >
                  <option value="">{t('common.choose')}</option>
                  {c.options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {c.field === 'paymentMode' ? t(`mode.${o.id as 'CASH'}`) : o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={id}
                  inputMode="decimal"
                  value={values[keyOf(c)] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [keyOf(c)]: e.target.value }))}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2"
                />
              )}
            </div>
          );
        })}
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
