import { describe, expect, it } from 'vitest';
import { guardSaleSources } from '../../src/modules/assistant/chat.service.js';

const godowns = [
  { id: 'g1', code: 'G1', name: 'Mandi Road Godown' },
  { id: 'g2', code: 'G2', name: 'Station Road Godown' },
];
const plan = (saleGodown: string | null) => ({
  operations: [
    { intent: 'PURCHASE', lines: [{ godown: 'Godown 1' }] },
    { intent: 'SALE', lines: [{ godown: saleGodown }] },
    { intent: 'SALE', lines: [{ godown: saleGodown }] },
  ],
});
const saleGodowns = (p: unknown) =>
  (p as ReturnType<typeof plan>).operations.slice(1).map((o) => o.lines[0]!.godown);

describe('a sale’s source godown is never guessed', () => {
  it('clears sale godowns copied from where the purchase was kept', () => {
    const said =
      'Suraj se 5 bori chawal kharide. Paanchon bori Godown 1 mein rakhe hain. Usmein se 3 bori Advik ko aur 1 bori Akshat ko beche.';
    expect(saleGodowns(guardSaleSources(plan('Godown 1'), null, said, godowns))).toEqual([
      null,
      null,
    ]);
  });

  it('keeps a source the user named: "Godown 1 se", "G2 से", "from Godown 2", or one already in the plan', () => {
    expect(saleGodowns(guardSaleSources(plan('G1'), null, 'Dono Godown 1 se', godowns))).toEqual([
      'G1',
      'G1',
    ]);
    expect(saleGodowns(guardSaleSources(plan('G2'), null, 'दोनों G2 से', godowns))).toEqual([
      'G2',
      'G2',
    ]);
    expect(saleGodowns(guardSaleSources(plan('G2'), null, 'both from Godown 2', godowns))).toEqual([
      'G2',
      'G2',
    ]);
    const before = plan('G2') as never;
    expect(saleGodowns(guardSaleSources(plan('G2'), before, 'rate 2500 kar do', godowns))).toEqual([
      'G2',
      'G2',
    ]);
  });
});
