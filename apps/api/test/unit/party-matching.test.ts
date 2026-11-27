import type { AiExtraction, AiLine } from '@boltabiz/shared';
import { describe, expect, it } from 'vitest';
import {
  isWalkInCustomer,
  matchPartyName,
  mentionedIn,
  partyNameFromMention,
  type Candidate,
} from '../../src/domain/matching.js';
import { phoneticKey, toLatin } from '../../src/domain/transliterate.js';
import { resolveExtraction, type CatalogSnapshot } from '../../src/modules/voice/resolve.js';

// The demo business's parties, as stored (English names, ids unchanged).
const PARTIES: CatalogSnapshot['parties'] = [
  { id: 'sharma', name: 'Sharma Kirana Store', type: 'CUSTOMER', aliases: ['sharma ji', 'sharma'] },
  { id: 'gupta', name: 'Gupta General Store', type: 'CUSTOMER', aliases: ['gupta ji', 'gupta'] },
  { id: 'verma', name: 'Verma Provision Store', type: 'CUSTOMER', aliases: ['verma ji'] },
  { id: 'ramesh', name: 'Ramesh Kirana', type: 'CUSTOMER', aliases: ['ramesh', 'ramesh bhai'] },
  { id: 'bansal', name: 'Bansal Traders', type: 'BOTH', aliases: ['bansal ji'] },
  { id: 'omDalMill', name: 'Om Dal Mill', type: 'SUPPLIER', aliases: ['om mill', 'dal mill'] },
  { id: 'kisanMandi', name: 'Kisan Mandi Traders', type: 'SUPPLIER', aliases: ['mandi wale'] },
  {
    id: 'sharmaAnaj',
    name: 'Sharma Anaj Bhandar',
    type: 'SUPPLIER',
    aliases: ['sharma ji', 'sharma'],
  },
  { id: 'guptaTraders', name: 'Gupta Traders', type: 'CUSTOMER', aliases: [] },
];

const all: Candidate[] = PARTIES.map((p) => ({ id: p.id, names: [p.name, ...p.aliases] }));
const ofType = (...types: string[]) =>
  PARTIES.filter((p) => types.includes(p.type)).map((p) => ({
    id: p.id,
    names: [p.name, ...p.aliases],
  }));
const customers = ofType('CUSTOMER', 'BOTH');
const suppliers = ofType('SUPPLIER', 'BOTH');

describe('transliteration', () => {
  it('romanises Devanagari close to common English spellings', () => {
    expect(toLatin('रमेश किराना')).toBe('ramesh kirana'); // common loanwords use their spelling
    expect(toLatin('बंसल ट्रेडर्स')).toBe('bansal traders');
    expect(toLatin('Ramesh किराना')).toBe('Ramesh kirana'); // mixed script
    expect(toLatin('रमेश')).toBe('ramesh'); // names are romanised by rule
    expect(toLatin('Gupta Traders')).toBe('Gupta Traders'); // Latin is untouched
  });
  it('folds spelling variants to one key', () => {
    expect(phoneticKey('kiraanaa')).toBe(phoneticKey('Kirana'));
    expect(phoneticKey('sharmaa')).toBe(phoneticKey('Sharma'));
    expect(phoneticKey('Shrma')).not.toBe(phoneticKey('Sharma'));
    expect(phoneticKey('Bansall')).toBe(phoneticKey('Bansal'));
  });
});

describe('Hindi names match their English records', () => {
  for (const [spoken, id] of [
    ['रमेश किराना', 'ramesh'],
    ['शर्मा किराना स्टोर', 'sharma'],
    ['बंसल ट्रेडर्स', 'bansal'],
    ['गुप्ता जनरल स्टोर', 'gupta'],
    ['वर्मा प्रोविज़न स्टोर', 'verma'],
    ['किसान मंडी ट्रेडर्स', 'kisanMandi'],
    ['ओम दाल मिल', 'omDalMill'],
    ['गुप्ता ट्रेडर्स', 'guptaTraders'],
  ] as const) {
    it(`${spoken} → ${id}`, () => {
      expect(matchPartyName(spoken, all)).toEqual({ kind: 'unique', id });
    });
  }
});

describe('English names still match', () => {
  for (const [spoken, id] of [
    ['Ramesh Kirana', 'ramesh'],
    ['Sharma Kirana Store', 'sharma'],
    ['Bansal Traders', 'bansal'],
    ['Gupta General Store', 'gupta'],
    ['Gupta Traders', 'guptaTraders'],
    ['gupta ji', 'gupta'], // alias beats a partial match on "Gupta Traders"
    ['Ramesh bhai', 'ramesh'],
  ] as const) {
    it(`${spoken} → ${id}`, () => {
      expect(matchPartyName(spoken, all)).toEqual({ kind: 'unique', id });
    });
  }
});

describe('spelling and transliteration variation', () => {
  for (const [spoken, id] of [
    ['Rames Kiraana', 'ramesh'],
    ['Bansal Tredars', 'bansal'],
    ['Bansall Traders', 'bansal'],
    ['Gupta Jenral Store', 'gupta'],
    ['Sharmaa Kirana Stor', 'sharma'],
    ['Varma Provision Store', 'verma'],
  ] as const) {
    it(`${spoken} → ${id}`, () => {
      expect(matchPartyName(spoken, all)).toEqual({ kind: 'unique', id });
    });
  }
});

describe('partial names', () => {
  it('picks the only party a partial name fits', () => {
    expect(matchPartyName('बंसल', all)).toEqual({ kind: 'unique', id: 'bansal' });
    expect(matchPartyName('Om Mill', all)).toEqual({ kind: 'unique', id: 'omDalMill' });
    expect(matchPartyName('किसान मंडी', all)).toEqual({ kind: 'unique', id: 'kisanMandi' });
  });
  it('asks when a partial name fits several parties', () => {
    expect(matchPartyName('Traders', all)).toEqual({
      kind: 'ambiguous',
      ids: expect.arrayContaining(['bansal', 'kisanMandi', 'guptaTraders']),
    });
    expect(matchPartyName('किराना', all)).toEqual({
      kind: 'ambiguous',
      ids: expect.arrayContaining(['sharma', 'ramesh']),
    });
  });
});

describe('partial names that skip a distinctive word', () => {
  it('"Kisan Traders" is only a suggestion for Kisan MANDI Traders, never picked', () => {
    const r = matchPartyName('Kisan Traders', suppliers);
    expect(r.kind).toBe('none');
    expect(r).toMatchObject({ suggestions: ['kisanMandi'] });
  });
  it('skipping only generic words is still confident', () => {
    expect(matchPartyName('Kisan Mandi', suppliers)).toEqual({ kind: 'unique', id: 'kisanMandi' });
    expect(matchPartyName('Om Dal', suppliers)).toEqual({ kind: 'unique', id: 'omDalMill' });
  });
});

describe('similar names and multiple matches', () => {
  it('asks between parties with the same alias', () => {
    // Both Sharma parties are aliased "sharma"; without a role filter it is a tie.
    expect(matchPartyName('शर्मा जी', all)).toEqual({
      kind: 'ambiguous',
      ids: expect.arrayContaining(['sharma', 'sharmaAnaj']),
    });
  });
  it('uses the role to separate customers from suppliers', () => {
    expect(matchPartyName('शर्मा जी', customers)).toEqual({ kind: 'unique', id: 'sharma' });
    expect(matchPartyName('शर्मा जी', suppliers)).toEqual({ kind: 'unique', id: 'sharmaAnaj' });
  });
  it('asks when two near-identical names are both plausible', () => {
    const twins: Candidate[] = [
      { id: 'a', names: ['Ramesh Kirana'] },
      { id: 'b', names: ['Ramesh Kirana Store'] },
      { id: 'c', names: ['Rakesh Kirana'] },
    ];
    expect(matchPartyName('रमेश किराना', twins)).toEqual({ kind: 'unique', id: 'a' });
    expect(matchPartyName('Ramesh', twins)).toEqual({
      kind: 'ambiguous',
      ids: expect.arrayContaining(['a', 'b']),
    });
    // "Ramesh" vs "Rakesh": one letter apart. Neither is picked from a weak match.
    expect(matchPartyName('Ramekh Kirana', twins).kind).not.toBe('unique');
  });
});

describe('weak or unknown names are never picked', () => {
  it('returns no match for unknown parties', () => {
    expect(matchPartyName('अग्रवाल ब्रदर्स', all)).toEqual({ kind: 'none' });
    expect(matchPartyName('Agarwal ji', all)).toEqual({ kind: 'none' });
    expect(matchPartyName('जी', all)).toEqual({ kind: 'none' });
  });
  it('offers a weak match as a suggestion instead of choosing it', () => {
    const r = matchPartyName('Ramekh Kirana', [{ id: 'ramesh', names: ['Ramesh Kirana'] }]);
    expect(r.kind).toBe('none');
    expect(r).toMatchObject({ suggestions: ['ramesh'] });
  });
  it('does not treat a vowel-less fragment as a confident match', () => {
    expect(matchPartyName('Rmsh Kirana', all).kind).not.toBe('unique');
  });
  it('does not match a name with an extra unknown word', () => {
    expect(matchPartyName('Ramesh Kirana Agarwal', all).kind).not.toBe('unique');
  });
});

// --- Through the resolver, as the voice API uses it -------------------------------------------

const snapshot: CatalogSnapshot = {
  units: [{ id: 'bori', code: 'bori', name: 'Bori', nameHi: 'बोरी', aliases: [] }],
  items: [
    {
      id: 'chana',
      name: 'Chana',
      nameHi: 'चना',
      aliases: [],
      isActive: true,
      baseUnitId: 'bori',
      units: [{ unitId: 'bori', factor: '1' }],
    },
  ],
  godowns: [{ id: 'g1', code: 'G1', name: 'Mandi Road Godown', nameHi: null, isActive: true }],
  parties: PARTIES,
};

const line: AiLine = {
  item: 'चना',
  quantity: '5',
  unit: 'बोरी',
  unitSize: null,
  rate: '2500',
  rateUnit: 'bori',
  amount: null,
  godown: 'Godown 1',
  toGodown: null,
  allocations: null,
};
const extraction = (over: Partial<AiExtraction>): AiExtraction => ({
  intent: 'SALE',
  party: null,
  lines: [line],
  totalAmount: null,
  daysAgo: null,
  payment: { status: 'NONE', amount: null, mode: null },
  unclear: [],
  ...over,
});
const partyOf = (r: ReturnType<typeof resolveExtraction>) =>
  r.kind === 'TRANSACTION' && r.clarifications.length === 0 ? r.draft.partyId : undefined;
const asks = (r: ReturnType<typeof resolveExtraction>) =>
  'clarifications' in r ? r.clarifications.map((c) => `${c.field}:${c.reason}`) : [];

describe('resolver with Hindi party names', () => {
  it('fills the party for sales and purchases without a dialog', () => {
    expect(partyOf(resolveExtraction(extraction({ party: 'रमेश किराना' }), snapshot))).toBe(
      'ramesh',
    );
    expect(
      partyOf(resolveExtraction(extraction({ intent: 'PURCHASE', party: 'ओम दाल मिल' }), snapshot)),
    ).toBe('omDalMill');
    // Bansal Traders is BOTH: found as a customer and as a supplier.
    expect(partyOf(resolveExtraction(extraction({ party: 'बंसल ट्रेडर्स' }), snapshot))).toBe('bansal');
    expect(
      partyOf(resolveExtraction(extraction({ intent: 'PURCHASE', party: 'बंसल ट्रेडर्स' }), snapshot)),
    ).toBe('bansal');
  });
  it('handles mixed-script mentions', () => {
    expect(partyOf(resolveExtraction(extraction({ party: 'Gupta जनरल store' }), snapshot))).toBe(
      'gupta',
    );
    expect(partyOf(resolveExtraction(extraction({ party: 'शर्मा ji' }), snapshot))).toBe('sharma');
  });
  it('fills the party for payments in and out', () => {
    const pay = (intent: 'PAYMENT_IN' | 'PAYMENT_OUT', party: string) =>
      resolveExtraction(
        extraction({
          intent,
          party,
          lines: [],
          payment: { status: 'FULL', amount: '3000', mode: 'UPI' },
        }),
        snapshot,
      );
    expect(partyOf(pay('PAYMENT_IN', 'गुप्ता जनरल स्टोर'))).toBe('gupta');
    expect(partyOf(pay('PAYMENT_OUT', 'किसान मंडी ट्रेडर्स'))).toBe('kisanMandi');
  });
  it('asks when ambiguous; proposes an unknown name as a new party instead of picking one', () => {
    const ambiguous = resolveExtraction(extraction({ party: 'किराना' }), snapshot);
    expect(asks(ambiguous)).toEqual(['party:AMBIGUOUS']);
    expect(ambiguous.kind === 'TRANSACTION' && ambiguous.draft.partyId).toBeUndefined();

    // No existing party is chosen; a new customer is proposed (created only on confirm).
    const unknown = resolveExtraction(extraction({ party: 'अग्रवाल ब्रदर्स' }), snapshot);
    expect(asks(unknown)).toEqual([]);
    expect(unknown.kind === 'TRANSACTION' && unknown.draft.partyId).toBe('new:p1');
  });
  it('lists a weak match first in the dialog without selecting it', () => {
    const r = resolveExtraction(extraction({ party: 'Ramekh Kirana' }), snapshot);
    expect(asks(r)).toEqual(['party:NOT_FOUND']);
    const c = 'clarifications' in r ? r.clarifications[0]! : null;
    // "Add as new" first, then the likely match, then every other customer.
    expect(c?.options[0]?.id).toBe('__new_party__');
    expect(c?.options[1]?.id).toBe('ramesh');
    expect(c?.options).toHaveLength(customers.length + 1);
  });
});

describe('walk-in customers are nobody in particular', () => {
  it('recognises unnamed customers in Hinglish, English and Hindi', () => {
    for (const m of [
      'Ek walk-in customer',
      'walk in customer',
      'cash customer',
      'koi grahak',
      'नकद ग्राहक',
      'ग्राहक',
    ])
      expect(isWalkInCustomer(m), m).toBe(true);
  });
  it('never treats a named business as walk-in', () => {
    for (const m of [
      'Customer Point Traders',
      'Sharma Kirana Store',
      'Grahak Seva Kendra',
      'Ramesh',
    ])
      expect(isWalkInCustomer(m), m).toBe(false);
  });
});

describe('names the AI reports must have been said', () => {
  it('accepts the same name in another script or spelling', () => {
    expect(mentionedIn('Sharma Anaj Bhandar', 'शर्मा अनाज भंडार से 5 क्विंटल गेहूं')).toBe(true);
    expect(mentionedIn('शर्मा अनाज भंडार', 'Sharma Anaj Bhandar se 5 quintal gehun')).toBe(true);
    expect(mentionedIn('Gupta Traders', 'Gupta Tradrs ko 1 bori chana')).toBe(true);
    expect(mentionedIn('Sharma ji', 'Sharma ji ko 2 bori')).toBe(true);
  });
  it('rejects a garbled or invented name (live Gemini once returned the first one)', () => {
    expect(mentionedIn('शरृनलल अनलल नदल', 'शर्मा अनाज भंडार से 5 क्विंटल गेहूं गोदाम 2 में')).toBe(false);
    expect(mentionedIn('Agarwal Traders', 'Gupta Traders ko 1 bori chana')).toBe(false);
  });
});

describe('names for new parties', () => {
  it('keeps a leading Shri (part of many business names) but drops particles and honorifics', () => {
    expect(partyNameFromMention('श्री गणेश ट्रेडर्स').name).toBe('Shri Ganesh Traders');
    expect(partyNameFromMention('Advik ji ko').name).toBe('Advik');
    expect(partyNameFromMention('Mohan bhai').name).toBe('Mohan');
  });
});

describe('restated names (live Gemini once returned "Sharma ji, Sharma Kirana Store wale")', () => {
  it('matches the part that names one party, never proposing "Sharma Sharma Kirana Store"', () => {
    expect(matchPartyName('Sharma ji, Sharma Kirana Store wale', customers)).toEqual({
      kind: 'unique',
      id: 'sharma',
    });
    expect(matchPartyName('Sharma Sharma Kirana Store', customers)).toEqual({
      kind: 'unique',
      id: 'sharma',
    });
  });
  it('stays ambiguous when the parts name different parties', () => {
    expect(matchPartyName('Gupta Traders, Bansal Traders', all).kind).toBe('ambiguous');
  });
  it('names a new party after the fuller part', () => {
    expect(partyNameFromMention('Neha ji, Neha Stores wali').name).toBe('Neha Stores');
  });
});
