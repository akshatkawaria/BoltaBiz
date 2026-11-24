import type { PostTransactionInput } from '@boltabiz/shared';
import type { ActorContext } from '../lib/context.js';
import type { Db } from '../lib/prisma.js';
import {
  createGodown,
  createItem,
  createParty,
  createUnit,
} from '../modules/catalog/catalog.service.js';
import { postTransaction } from '../modules/posting/posting.service.js';

/**
 * A fictional grain and pulses wholesaler with two godowns.
 * All stock and balances are created through the real posting engine, so the demo data obeys
 * exactly the same rules as live data.
 */
export const DEMO = {
  business: { name: 'Annapurna Grain Traders' },
  owner: { phone: '9000000001', name: 'Suresh Agarwal' },
  staff: { phone: '9000000002', name: 'Ramu' },
} as const;

const daysAgo = (days: number): Date => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(10, 0, 0, 0);
  return date;
};

export type DemoSeedResult = {
  businessId: string;
  owner: ActorContext;
  staff: ActorContext;
  ids: {
    units: Record<'kg' | 'quintal' | 'bori' | 'katta', string>;
    godowns: Record<'G1' | 'G2', string>;
    items: Record<'gehun' | 'chana' | 'toor' | 'moong' | 'cheeni' | 'chawal', string>;
    parties: Record<
      | 'sharma'
      | 'gupta'
      | 'guptaTraders'
      | 'verma'
      | 'ramesh'
      | 'bansal'
      | 'omDalMill'
      | 'kisanMandi'
      | 'sharmaAnaj',
      string
    >;
  };
};

/** Seeds an EMPTY database. Call resetAllData first when re-seeding. */
export async function seedDemo(db: Db): Promise<DemoSeedResult> {
  const business = await db.business.create({ data: DEMO.business });
  const businessId = business.id;
  const [ownerUser, staffUser] = await Promise.all([
    db.user.create({ data: DEMO.owner }),
    db.user.create({ data: DEMO.staff }),
  ]);
  await db.membership.createMany({
    data: [
      { businessId, userId: ownerUser.id, role: 'OWNER' },
      { businessId, userId: staffUser.id, role: 'STAFF' },
    ],
  });
  const owner: ActorContext = { businessId, userId: ownerUser.id, role: 'OWNER' };
  const staff: ActorContext = { businessId, userId: staffUser.id, role: 'STAFF' };

  // Units: only names here. Sizes are per product (ItemUnit).
  const kg = await createUnit(db, businessId, {
    code: 'kg',
    name: 'Kilogram',
    nameHi: 'किलो',
    kind: 'MASS',
    aliases: ['kilo', 'kilogram', 'किलोग्राम'],
  });
  const quintal = await createUnit(db, businessId, {
    code: 'quintal',
    name: 'Quintal',
    nameHi: 'क्विंटल',
    kind: 'MASS',
    aliases: ['kuntal', 'qtl'],
  });
  const bori = await createUnit(db, businessId, {
    code: 'bori',
    name: 'Bori',
    nameHi: 'बोरी',
    kind: 'COUNT',
    aliases: ['bora', 'bag', 'बोरा'],
  });
  const katta = await createUnit(db, businessId, {
    code: 'katta',
    name: 'Katta',
    nameHi: 'कट्टा',
    kind: 'COUNT',
    aliases: ['kattā'],
  });

  const g1 = await createGodown(db, businessId, {
    code: 'G1',
    name: 'Mandi Road Godown',
    nameHi: 'मंडी रोड गोदाम',
  });
  const g2 = await createGodown(db, businessId, {
    code: 'G2',
    name: 'Station Road Godown',
    nameHi: 'स्टेशन रोड गोदाम',
  });

  // Product-specific bag sizes: a bori of chana is not the same weight as a bori of cheeni.
  const item = (
    name: string,
    nameHi: string,
    category: string,
    aliases: string[],
    units: { unitId: string; factor: string }[],
  ) =>
    createItem(db, businessId, {
      name,
      nameHi,
      category,
      baseUnitId: kg.id,
      aliases,
      units: [...units, { unitId: quintal.id, factor: '100' }],
    });

  const gehun = await item(
    'Gehun',
    'गेहूं',
    'Anaj',
    ['wheat', 'gehu', 'gehoon'],
    [{ unitId: bori.id, factor: '50' }],
  );
  const chana = await item(
    'Chana',
    'चना',
    'Anaj',
    ['chick pea', 'kala chana'],
    [{ unitId: bori.id, factor: '40' }],
  );
  const toor = await item(
    'Toor Dal',
    'तूर दाल',
    'Dal',
    ['arhar', 'arhar dal', 'tuar', 'toor'],
    [{ unitId: bori.id, factor: '30' }],
  );
  const moong = await item(
    'Moong Dal',
    'मूंग दाल',
    'Dal',
    ['moong', 'mung'],
    [{ unitId: bori.id, factor: '30' }],
  );
  const cheeni = await item(
    'Cheeni',
    'चीनी',
    'Cheeni',
    ['sugar', 'shakkar'],
    [{ unitId: bori.id, factor: '50' }],
  );
  const chawal = await item(
    'Basmati Chawal',
    'बासमती चावल',
    'Chawal',
    ['basmati', 'chawal', 'rice'],
    [{ unitId: katta.id, factor: '25' }],
  );

  const party = (
    name: string,
    type: 'CUSTOMER' | 'SUPPLIER' | 'BOTH',
    phone: string,
    aliases: string[],
  ) => createParty(db, businessId, { name, type, phone, aliases });

  const sharma = await party('Sharma Kirana Store', 'CUSTOMER', '9876500001', [
    'sharma ji',
    'sharma',
  ]);
  const gupta = await party('Gupta General Store', 'CUSTOMER', '9876500002', ['gupta ji', 'gupta']);
  const verma = await party('Verma Provision Store', 'CUSTOMER', '9876500003', ['verma ji']);
  const ramesh = await party('Ramesh Kirana', 'CUSTOMER', '9876500004', ['ramesh', 'ramesh bhai']);
  const bansal = await party('Bansal Traders', 'BOTH', '9876500005', ['bansal ji']);
  const omDalMill = await party('Om Dal Mill', 'SUPPLIER', '9876500006', ['om mill', 'dal mill']);
  const kisanMandi = await party('Kisan Mandi Traders', 'SUPPLIER', '9876500007', ['mandi wale']);
  // A supplier also called "Sharma ji": purchases resolve to it, sales to Sharma Kirana Store.
  const sharmaAnaj = await party('Sharma Anaj Bhandar', 'SUPPLIER', '9876500008', [
    'sharma ji',
    'sharma',
  ]);
  const guptaTraders = await party('Gupta Traders', 'CUSTOMER', '9876500009', []);

  const post = (input: PostTransactionInput) => postTransaction(db, owner, input);

  // Opening stock, entered in bori/katta and stored in kg.
  const open = (godownId: string, itemId: string, quantity: string, unitId = bori.id) => ({
    itemId,
    godownId,
    quantity,
    unitId,
  });
  await post({
    type: 'OPENING_STOCK',
    occurredAt: daysAgo(7),
    notes: 'Opening stock',
    lines: [
      open(g1.id, gehun.id, '120'),
      open(g1.id, chana.id, '80'),
      open(g1.id, toor.id, '60'),
      open(g1.id, cheeni.id, '40'),
      open(g1.id, moong.id, '20'),
      open(g2.id, gehun.id, '60'),
      open(g2.id, chana.id, '15'),
      open(g2.id, moong.id, '45'),
      open(g2.id, cheeni.id, '25'),
      open(g2.id, chawal.id, '100', katta.id),
    ],
  });

  // Opening udhaar and payables.
  const openingBalances: [string, string, 'RECEIVABLE' | 'PAYABLE'][] = [
    [sharma.id, '12500', 'RECEIVABLE'],
    [gupta.id, '4800', 'RECEIVABLE'],
    [ramesh.id, '2150', 'RECEIVABLE'],
    [bansal.id, '7600', 'RECEIVABLE'],
    [omDalMill.id, '35000', 'PAYABLE'],
  ];
  for (const [partyId, amount, direction] of openingBalances) {
    await post({ type: 'OPENING_BALANCE', partyId, amount, direction, occurredAt: daysAgo(7) });
  }

  // Purchase: 40 bori toor dal @ ₹3,300/bori into G1, ₹50,000 paid by UPI, rest on credit.
  await post({
    type: 'PURCHASE',
    partyId: omDalMill.id,
    occurredAt: daysAgo(3),
    lines: [{ itemId: toor.id, godownId: g1.id, quantity: '40', unitId: bori.id, rate: '3300' }],
    payment: { amount: '50000', mode: 'UPI' },
  });

  // Sale: chana priced per kg, cheeni per bori; ₹10,000 cash, rest udhaar.
  await post({
    type: 'SALE',
    partyId: sharma.id,
    occurredAt: daysAgo(2),
    lines: [
      {
        itemId: chana.id,
        godownId: g1.id,
        quantity: '10',
        unitId: bori.id,
        rate: '62',
        rateUnitId: kg.id,
      },
      { itemId: cheeni.id, godownId: g1.id, quantity: '5', unitId: bori.id, rate: '2150' },
    ],
    payment: { amount: '10000', mode: 'CASH' },
  });

  await post({
    type: 'PAYMENT_IN',
    partyId: gupta.id,
    amount: '3000',
    mode: 'UPI',
    occurredAt: daysAgo(1),
  });

  await post({
    type: 'STOCK_TRANSFER',
    occurredAt: daysAgo(1),
    lines: [
      { itemId: gehun.id, fromGodownId: g1.id, toGodownId: g2.id, quantity: '20', unitId: bori.id },
    ],
  });

  // Walk-in cash sale: no party, fully paid.
  await post({
    type: 'SALE',
    occurredAt: daysAgo(0),
    lines: [{ itemId: moong.id, godownId: g2.id, quantity: '2', unitId: bori.id, rate: '3150' }],
    payment: { amount: '6300', mode: 'CASH' },
  });

  return {
    businessId,
    owner,
    staff,
    ids: {
      units: { kg: kg.id, quintal: quintal.id, bori: bori.id, katta: katta.id },
      godowns: { G1: g1.id, G2: g2.id },
      items: {
        gehun: gehun.id,
        chana: chana.id,
        toor: toor.id,
        moong: moong.id,
        cheeni: cheeni.id,
        chawal: chawal.id,
      },
      parties: {
        sharma: sharma.id,
        gupta: gupta.id,
        verma: verma.id,
        ramesh: ramesh.id,
        bansal: bansal.id,
        omDalMill: omDalMill.id,
        kisanMandi: kisanMandi.id,
        sharmaAnaj: sharmaAnaj.id,
        guptaTraders: guptaTraders.id,
      },
    },
  };
}
