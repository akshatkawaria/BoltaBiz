import { describe, expect, it } from 'vitest';
import type { Clarification } from '../../api/types';
import { toAnswers } from './ClarificationForm';

const c = (over: Partial<Clarification>): Clarification => ({
  field: 'godown',
  reason: 'MISSING',
  message: '',
  options: [],
  ...over,
});

describe('toAnswers', () => {
  it('maps clarifications to the API answers shape', () => {
    const answers = toAnswers(
      [
        c({ field: 'party', options: [{ id: 'p1', label: 'Gupta Traders' }] }),
        c({ field: 'godown', lineIndex: 1, options: [{ id: 'g1', label: 'G1' }] }),
        c({ field: 'rate', lineIndex: 0 }),
        c({ field: 'paymentMode', options: [{ id: 'CASH', label: 'Cash' }] }),
      ],
      { 'party:-': 'p1', 'godown:1': 'g1', 'rate:0': '2500', 'paymentMode:-': 'CASH' },
      {},
    );
    expect(answers).toEqual({
      partyId: 'p1',
      paymentMode: 'CASH',
      lines: [{ rate: '2500' }, { godownId: 'g1' }],
    });
  });

  it('treats a rate question with options as the rate unit', () => {
    const answers = toAnswers(
      [c({ field: 'rate', lineIndex: 0, options: [{ id: 'qtl', label: 'quintal' }] })],
      { 'rate:0': 'qtl' },
      {},
    );
    expect(answers.lines).toEqual([{ rateUnitId: 'qtl' }]);
  });

  it('keeps earlier answers and ignores blanks', () => {
    const answers = toAnswers(
      [c({ field: 'unit', lineIndex: 0 })],
      { 'unit:0': '  ' },
      { partyId: 'p1', lines: [{ godownId: 'g2' }] },
    );
    expect(answers).toEqual({ partyId: 'p1', lines: [{ godownId: 'g2' }] });
  });
});
