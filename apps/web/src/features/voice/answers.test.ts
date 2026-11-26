import { NEW_PARTY_OPTION } from '@boltabiz/shared';
import { describe, expect, it } from 'vitest';
import type { Clarification } from '../../api/types';
import { keyOf, toAnswers } from './ClarificationForm';

const c = (over: Partial<Clarification>): Clarification => ({
  field: 'godown',
  reason: 'MISSING',
  message: '',
  options: [],
  ...over,
});
const values = (list: [Clarification, string][]) =>
  Object.fromEntries(list.map(([q, v]) => [keyOf(q), v]));

describe('toAnswers', () => {
  it('maps clarifications to the API answers shape', () => {
    const party = c({ field: 'party', options: [{ id: 'p1', label: 'Gupta Traders' }] });
    const godown = c({ field: 'godown', lineIndex: 1, options: [{ id: 'g1', label: 'G1' }] });
    const rate = c({ field: 'rate', lineIndex: 0 });
    const mode = c({ field: 'paymentMode', options: [{ id: 'CASH', label: 'Cash' }] });
    const answers = toAnswers(
      [party, godown, rate, mode],
      values([
        [party, 'p1'],
        [godown, 'g1'],
        [rate, '2500'],
        [mode, 'CASH'],
      ]),
      { operations: [] },
    );
    expect(answers).toEqual({
      operations: [
        { partyId: 'p1', paymentMode: 'CASH', lines: [{ rate: '2500' }, { godownId: 'g1' }] },
      ],
    });
  });

  it('treats a rate question with options as the rate unit', () => {
    const q = c({ field: 'rate', lineIndex: 0, options: [{ id: 'qtl', label: 'quintal' }] });
    const answers = toAnswers([q], values([[q, 'qtl']]), { operations: [] });
    expect(answers.operations[0]!.lines).toEqual([{ rateUnitId: 'qtl' }]);
  });

  it('keeps earlier answers and ignores blanks', () => {
    const q = c({ field: 'unit', lineIndex: 0 });
    const answers = toAnswers([q], values([[q, '  ']]), {
      operations: [{ partyId: 'p1', lines: [{ godownId: 'g2' }] }],
    });
    expect(answers).toEqual({ operations: [{ partyId: 'p1', lines: [{ godownId: 'g2' }] }] });
  });

  it('answers each step of a multi-step command separately', () => {
    const second = c({ field: 'godown', operationIndex: 2, lineIndex: 0 });
    const split = c({ field: 'godown', operationIndex: 0, lineIndex: 0, allocationIndex: 1 });
    const total = c({ field: 'allocation', reason: 'MISMATCH', operationIndex: 0, lineIndex: 0 });
    const answers = toAnswers(
      [second, split, total],
      values([
        [second, 'g1'],
        [split, 'g2'],
        [total, '6'],
      ]),
      { operations: [] },
    );
    expect(answers.operations).toEqual([
      { lines: [{ allocations: [{}, { godownId: 'g2' }], quantity: '6' }] },
      {},
      { lines: [{ godownId: 'g1' }] },
    ]);
  });

  it('sends "add new party" with a corrected name instead of a party id', () => {
    const q = c({
      field: 'party',
      reason: 'OTHER_ROLE',
      options: [{ id: NEW_PARTY_OPTION, label: 'Ramesh' }],
    });
    const answers = toAnswers(
      [q],
      { [keyOf(q)]: NEW_PARTY_OPTION, [`${keyOf(q)}:name`]: 'Ramesh Kisan' },
      { operations: [{ partyId: 'old' }] },
    );
    expect(answers.operations).toEqual([{ newParty: true, newPartyName: 'Ramesh Kisan' }]);
  });
});
