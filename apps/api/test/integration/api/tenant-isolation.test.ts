/**
 * Multi-tenant isolation: Business A's users must never read or change Business B's data.
 *
 * Every route of the real app is enumerated from Express itself and must appear in the matrix
 * below (a new route without a case fails the coverage test). Each case is sent as A's OWNER
 * (the most privileged role) using B's real ids, and:
 *   - ID routes (B's id in the path, body or query) must be refused with a 4xx;
 *   - list/read routes must answer 200 and must not contain any of B's ids;
 *   - every response is scanned for B's ids;
 *   - afterwards a snapshot of all of B's data must be byte-for-byte unchanged.
 * Plus: no session, forged/edited sessions, stolen preview tokens and client-supplied business
 * ids.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetAllData } from '../../../src/lib/dbReset.js';
import { signToken } from '../../../src/lib/tokens.js';
import { createAudit } from '../../../src/modules/audits/audits.service.js';
import { postTransaction } from '../../../src/modules/posting/posting.service.js';
import { runReminders } from '../../../src/modules/reminders/reminders.engine.js';
import { recordFollowUp } from '../../../src/modules/reminders/reminders.service.js';
import { DEMO, seedDemo } from '../../../src/seed/demoData.js';
import { createFixtureBusiness, type Fixture } from '../fixtures.js';
import { createTestDb } from '../testDb.js';
import { buildApp, loginAs, newKey, TEST_SECRET, type Agent } from './helpers.js';

const db = createTestDb();
const app = buildApp(db);

type BIds = {
  businessId: string;
  party: string;
  party2: string;
  supplier: string;
  item: string;
  item2: string;
  godown: string;
  godown2: string;
  bori: string;
  size: string;
  sale: string;
  payment: string;
  audit: string;
  reminder: string;
  followUp: string;
  staffUser: string;
  ownerPhone: string;
};

let B: BIds;
let fx: Fixture;
let ownerA: Agent;
let ownerAUserId: string;
let aBusinessId: string;

/** Every one of B's row ids, to scan responses for leaks. */
let bIdList: string[] = [];

async function buildBusinessB(): Promise<BIds> {
  fx = await createFixtureBusiness(db, 'Business B Traders');
  const post = (input: object) => postTransaction(db, fx.owner, input);
  await post({
    type: 'OPENING_STOCK',
    lines: [
      { itemId: fx.items.chana, godownId: fx.godowns.g1, quantity: '50', unitId: fx.units.bori },
    ],
  });
  const sale = (
    await post({
      type: 'SALE',
      partyId: fx.parties.customer,
      dueDate: '2026-11-01',
      lines: [
        {
          itemId: fx.items.chana,
          godownId: fx.godowns.g1,
          quantity: '2',
          unitId: fx.units.bori,
          rate: '2000',
        },
      ],
    })
  ).transaction;
  const payment = (
    await post({
      type: 'PAYMENT_IN',
      partyId: fx.parties.customer,
      amount: '500',
      mode: 'UPI',
      allocations: [{ billId: sale.id, amount: '500' }],
    })
  ).transaction;
  await post({
    type: 'OPENING_BALANCE',
    partyId: fx.parties.customer2,
    amount: '900',
    direction: 'RECEIVABLE',
  });
  const audit = await createAudit(db, fx.owner, { godownId: fx.godowns.g2 });
  await runReminders(db, fx.businessId, new Date('2026-12-19T06:00:00Z'));
  const reminder = await db.reminder.findFirstOrThrow({ where: { businessId: fx.businessId } });
  const followUp = await recordFollowUp(
    db,
    fx.owner,
    { partyId: fx.parties.customer, action: 'NO_RESPONSE', channel: 'CALL' },
    new Date('2026-12-19T06:00:00Z'),
  );
  const size = await db.itemUnit.findFirstOrThrow({
    where: { businessId: fx.businessId, itemId: fx.items.chana, unitId: fx.units.bori },
  });
  // Unique marker names, so any response mentioning B's records by name is caught too.
  await db.party.update({
    where: { id: fx.parties.customer },
    data: { name: 'BIZB Customer One' },
  });
  await db.party.update({
    where: { id: fx.parties.customer2 },
    data: { name: 'BIZB Customer Two' },
  });
  await db.party.update({ where: { id: fx.parties.supplier }, data: { name: 'BIZB Supplier' } });
  await db.item.update({ where: { id: fx.items.chana }, data: { name: 'BIZB Chana' } });
  await db.item.update({ where: { id: fx.items.cheeni }, data: { name: 'BIZB Cheeni' } });
  await db.godown.update({ where: { id: fx.godowns.g1 }, data: { name: 'BIZB Godown One' } });
  await db.godown.update({ where: { id: fx.godowns.g2 }, data: { name: 'BIZB Godown Two' } });
  await db.business.update({ where: { id: fx.businessId }, data: { name: 'BIZB Business' } });
  const owner = await db.user.findUniqueOrThrow({ where: { id: fx.owner.userId } });
  return {
    businessId: fx.businessId,
    party: fx.parties.customer,
    party2: fx.parties.customer2,
    supplier: fx.parties.supplier,
    item: fx.items.chana,
    item2: fx.items.cheeni,
    godown: fx.godowns.g1,
    godown2: fx.godowns.g2,
    bori: fx.units.bori,
    size: size.id,
    sale: sale.id,
    payment: payment.id,
    audit: audit.id,
    reminder: reminder.id,
    followUp: followUp.id,
    staffUser: fx.staff.userId,
    ownerPhone: owner.phone,
  };
}

/** Everything Business B owns, in a stable form. Must not change during the attacks. */
async function snapshotB(businessId: string) {
  const where = { businessId };
  const order = { id: 'asc' as const };
  return JSON.stringify({
    business: await db.business.findUniqueOrThrow({ where: { id: businessId } }),
    parties: await db.party.findMany({ where, orderBy: order }),
    items: await db.item.findMany({ where, orderBy: order }),
    itemUnits: await db.itemUnit.findMany({ where, orderBy: order }),
    units: await db.unit.findMany({ where, orderBy: order }),
    godowns: await db.godown.findMany({ where, orderBy: order }),
    transactions: await db.transaction.findMany({ where, orderBy: order }),
    lines: await db.transactionLine.findMany({ where, orderBy: order }),
    movements: await db.stockMovement.findMany({ where, orderBy: order }),
    stock: await db.stockBalance.findMany({
      where,
      orderBy: [{ godownId: 'asc' }, { itemId: 'asc' }],
    }),
    ledger: await db.ledgerEntry.findMany({ where, orderBy: order }),
    allocations: await db.paymentAllocation.findMany({ where, orderBy: order }),
    dueDateChanges: await db.dueDateChange.findMany({ where, orderBy: order }),
    audits: await db.stockAudit.findMany({ where, orderBy: order }),
    auditLines: await db.stockAuditLine.findMany({ where, orderBy: order }),
    reminders: await db.reminder.findMany({ where, orderBy: order }),
    followUps: await db.followUp.findMany({ where, orderBy: order }),
    memberships: await db.membership.findMany({ where, orderBy: { userId: 'asc' } }),
    users: await db.user.findMany({
      where: { memberships: { some: { businessId } } },
      select: { id: true, phone: true, name: true, passwordHash: true },
      orderBy: order,
    }),
  });
}

beforeAll(async () => {
  await resetAllData(db);
  const seeded = await seedDemo(db);
  aBusinessId = seeded.businessId;
  ownerAUserId = seeded.owner.userId;
  B = await buildBusinessB();
  bIdList = Object.entries(B)
    .filter(([k]) => k !== 'ownerPhone' && k !== 'businessId')
    .map(([, v]) => v)
    .concat(B.businessId);
  ownerA = await loginAs(app, DEMO.owner.phone);
}, 60_000);

afterAll(async () => {
  await db.$disconnect();
});

// ───────────── Route enumeration ─────────────

type Layer = {
  route?: { path: string; methods: Record<string, boolean> };
  handle?: { stack?: Layer[] };
  rawPath?: string;
};

/** All METHOD /path pairs registered on the app, read from Express's own router. */
function listRoutes(): string[] {
  const out: string[] = [];
  const walk = (stack: Layer[], prefix: string) => {
    for (const l of stack) {
      if (l.route) {
        const path = l.route.path === '/' && prefix ? '' : l.route.path;
        for (const m of Object.keys(l.route.methods))
          out.push(`${m.toUpperCase()} ${prefix}${path}`);
      } else if (l.handle?.stack) {
        const raw = typeof l.rawPath === 'string' && l.rawPath !== '/' ? l.rawPath : '';
        walk(l.handle.stack, prefix + raw);
      }
    }
  };
  walk((app as unknown as { router: { stack: Layer[] } }).router.stack, '');
  return [...new Set(out)].sort();
}

/** Routes anyone may call without a session. Everything else must be protected. */
const PUBLIC_ROUTES = new Set([
  'GET /api/v1/health',
  'GET /api/v1/auth/config',
  'GET /api/v1/auth/demo-accounts',
  'POST /api/v1/auth/demo-login',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/logout',
]);

// ───────────── The matrix ─────────────

type Kind =
  /** B's id is in the request: must be refused (4xx) and change nothing. */
  | 'b-id'
  /** Reads A's own data: must be 200 and contain none of B's ids. */
  | 'list'
  /** Acts on A's own business (settings, new records, AI without a key…): any status, no leak. */
  | 'own';

type Case = {
  kind: Kind;
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  body?: object;
};

const saleBody = () => ({
  partyId: B.party,
  lines: [{ itemId: B.item, godownId: B.godown, quantity: '1', unitId: B.bori, rate: '100' }],
});
const purchaseBody = () => ({
  partyId: B.supplier,
  lines: [{ itemId: B.item, godownId: B.godown, quantity: '1', unitId: B.bori, rate: '100' }],
});
const paymentBody = () => ({
  type: 'PAYMENT_IN',
  partyId: B.party,
  amount: '100',
  mode: 'CASH',
  allocations: [{ billId: B.sale, amount: '100' }],
});
const transferBody = () => ({
  lines: [
    {
      itemId: B.item,
      fromGodownId: B.godown,
      toGodownId: B.godown2,
      quantity: '1',
      unitId: B.bori,
    },
  ],
});

/** Keyed by the enumerated route signature; each route has at least one case. */
function matrix(): Record<string, Case[]> {
  const V = '/api/v1';
  const c = (kind: Kind, method: Case['method'], path: string, body?: object): Case => ({
    kind,
    method,
    path: V + path,
    ...(body && { body }),
  });
  return {
    'POST /api/v1/auth/password': [
      c('own', 'post', '/auth/password', { newPassword: 'x'.repeat(4) }),
    ],
    'GET /api/v1/auth/me': [c('list', 'get', '/auth/me')],
    // Catalog
    'GET /api/v1/units': [c('list', 'get', '/units')],
    'POST /api/v1/units': [c('own', 'post', '/units', { code: 'tin', name: 'Tin', kind: 'COUNT' })],
    'GET /api/v1/godowns': [c('list', 'get', '/godowns')],
    'GET /api/v1/godowns/:id': [c('b-id', 'get', `/godowns/${B.godown}`)],
    'POST /api/v1/godowns': [c('own', 'post', '/godowns', { code: 'G9', name: 'A Godown 9' })],
    'PATCH /api/v1/godowns/:id': [c('b-id', 'patch', `/godowns/${B.godown}`, { name: 'Hacked' })],
    'DELETE /api/v1/godowns/:id': [c('b-id', 'delete', `/godowns/${B.godown2}`)],
    'GET /api/v1/items': [c('list', 'get', '/items')],
    'GET /api/v1/items/:id': [c('b-id', 'get', `/items/${B.item}`)],
    'POST /api/v1/items': [
      c('own', 'post', '/items', { name: 'A Only Item', baseUnitId: B.bori, units: [] }),
    ],
    'PATCH /api/v1/items/:id': [c('b-id', 'patch', `/items/${B.item}`, { name: 'Hacked' })],
    'POST /api/v1/items/:id/units': [
      c('b-id', 'post', `/items/${B.item}/units`, { unitId: B.bori, factor: '25' }),
    ],
    'PATCH /api/v1/items/:id/units/:sizeId': [
      c('b-id', 'patch', `/items/${B.item}/units/${B.size}`, { isActive: false }),
    ],
    'DELETE /api/v1/items/:id': [c('b-id', 'delete', `/items/${B.item2}`)],
    'GET /api/v1/parties': [c('list', 'get', '/parties')],
    'GET /api/v1/parties/:id': [c('b-id', 'get', `/parties/${B.party}`)],
    'POST /api/v1/parties': [
      c('own', 'post', '/parties', { name: 'A New Party', type: 'CUSTOMER' }),
    ],
    'PATCH /api/v1/parties/:id': [
      c('b-id', 'patch', `/parties/${B.party}`, { phone: '9999999999' }),
    ],
    'DELETE /api/v1/parties/:id': [c('b-id', 'delete', `/parties/${B.party2}`)],
    // Ledger
    'GET /api/v1/ledger/outstanding': [c('list', 'get', '/ledger/outstanding')],
    'GET /api/v1/parties/:id/ledger': [c('b-id', 'get', `/parties/${B.party}/ledger`)],
    // Transactions and workflows
    'GET /api/v1/transactions': [
      c('list', 'get', '/transactions'),
      c('list', 'get', `/transactions?partyId=${B.party}`),
    ],
    'POST /api/v1/transactions/preview': [
      c('b-id', 'post', '/transactions/preview', { type: 'SALE', ...saleBody() }),
    ],
    'POST /api/v1/transactions': [
      c('b-id', 'post', '/transactions', { type: 'SALE', ...saleBody() }),
    ],
    'GET /api/v1/transactions/:id': [c('b-id', 'get', `/transactions/${B.sale}`)],
    'POST /api/v1/transactions/:id/void': [
      c('b-id', 'post', `/transactions/${B.sale}/void`, { reason: 'cross-business attempt' }),
    ],
    'GET /api/v1/sales': [c('list', 'get', '/sales')],
    'POST /api/v1/sales/preview': [c('b-id', 'post', '/sales/preview', saleBody())],
    'POST /api/v1/sales': [c('b-id', 'post', '/sales', saleBody())],
    'GET /api/v1/purchases': [c('list', 'get', '/purchases')],
    'POST /api/v1/purchases/preview': [c('b-id', 'post', '/purchases/preview', purchaseBody())],
    'POST /api/v1/purchases': [c('b-id', 'post', '/purchases', purchaseBody())],
    'GET /api/v1/payments': [c('list', 'get', '/payments')],
    'POST /api/v1/payments/preview': [c('b-id', 'post', '/payments/preview', paymentBody())],
    'POST /api/v1/payments': [c('b-id', 'post', '/payments', paymentBody())],
    'GET /api/v1/transfers': [c('list', 'get', '/transfers')],
    'POST /api/v1/transfers/preview': [c('b-id', 'post', '/transfers/preview', transferBody())],
    'POST /api/v1/transfers': [c('b-id', 'post', '/transfers', transferBody())],
    'POST /api/v1/plans/preview': [
      c('b-id', 'post', '/plans/preview', { operations: [{ type: 'SALE', ...saleBody() }] }),
    ],
    'POST /api/v1/plans': [
      c('b-id', 'post', '/plans', { operations: [{ type: 'SALE', ...saleBody() }] }),
    ],
    'GET /api/v1/plans/profit/today': [c('list', 'get', '/plans/profit/today')],
    // Team
    'GET /api/v1/team': [c('list', 'get', '/team')],
    'POST /api/v1/team': [
      // Adding B's owner phone to A must not touch B or B's credentials.
      c('own', 'post', '/team', {
        phone: B.ownerPhone,
        name: 'Someone',
        role: 'STAFF',
        password: 'pass-word-2026',
      }),
    ],
    'POST /api/v1/team/:userId/password': [
      c('b-id', 'post', `/team/${B.staffUser}/password`, { password: 'pass-word-2026' }),
    ],
    // Inventory and dashboard
    'GET /api/v1/inventory/stock': [
      c('list', 'get', '/inventory/stock'),
      c('list', 'get', `/inventory/stock?itemId=${B.item}&godownId=${B.godown}`),
    ],
    'GET /api/v1/inventory/movements': [
      c('list', 'get', '/inventory/movements'),
      c('list', 'get', `/inventory/movements?itemId=${B.item}&godownId=${B.godown}`),
    ],
    'GET /api/v1/dashboard/summary': [c('list', 'get', '/dashboard/summary')],
    // Stock audits
    'GET /api/v1/audits': [c('list', 'get', '/audits')],
    'POST /api/v1/audits': [c('b-id', 'post', '/audits', { godownId: B.godown2 })],
    'GET /api/v1/audits/:id': [c('b-id', 'get', `/audits/${B.audit}`)],
    'GET /api/v1/audits/:id/report': [c('b-id', 'get', `/audits/${B.audit}/report`)],
    'PUT /api/v1/audits/:id/counts': [
      c('b-id', 'put', `/audits/${B.audit}/counts`, {
        lines: [{ itemId: B.item, quantity: '1', unitId: B.bori }],
      }),
    ],
    'DELETE /api/v1/audits/:id/counts/:itemId': [
      c('b-id', 'delete', `/audits/${B.audit}/counts/${B.item}`),
    ],
    'POST /api/v1/audits/:id/approve': [c('b-id', 'post', `/audits/${B.audit}/approve`, {})],
    'POST /api/v1/audits/:id/cancel': [
      c('b-id', 'post', `/audits/${B.audit}/cancel`, { reason: 'cross-business attempt' }),
    ],
    // Udhaar, reminders, follow-ups, WhatsApp
    'GET /api/v1/udhaar/reminders': [c('list', 'get', '/udhaar/reminders')],
    'GET /api/v1/udhaar/reminders/settings': [c('list', 'get', '/udhaar/reminders/settings')],
    'PATCH /api/v1/udhaar/reminders/settings': [
      c('own', 'patch', '/udhaar/reminders/settings', { reminderDaysBefore: 2 }),
    ],
    'POST /api/v1/udhaar/reminders/run': [c('own', 'post', '/udhaar/reminders/run', {})],
    'POST /api/v1/udhaar/reminders/follow-ups': [
      c('b-id', 'post', '/udhaar/reminders/follow-ups', {
        partyId: B.party,
        action: 'CONTACTED',
      }),
      c('b-id', 'post', '/udhaar/reminders/follow-ups', {
        partyId: B.party,
        reminderId: B.reminder,
        action: 'CONTACTED',
      }),
    ],
    'POST /api/v1/udhaar/reminders/:id/snooze': [
      c('b-id', 'post', `/udhaar/reminders/${B.reminder}/snooze`, { until: '2030-01-01' }),
    ],
    'GET /api/v1/udhaar/reminders/history/:partyId': [
      c('b-id', 'get', `/udhaar/reminders/history/${B.party}`),
    ],
    'GET /api/v1/udhaar/whatsapp/draft': [
      c('b-id', 'get', `/udhaar/whatsapp/draft?partyId=${B.party}`),
    ],
    'POST /api/v1/udhaar/whatsapp/record': [
      c('b-id', 'post', '/udhaar/whatsapp/record', {
        partyId: B.party,
        event: 'PREPARED',
        message: 'hello',
      }),
    ],
    'PATCH /api/v1/udhaar/whatsapp/parties/:id': [
      c('b-id', 'patch', `/udhaar/whatsapp/parties/${B.party}`, { optOut: true }),
    ],
    'GET /api/v1/udhaar/settings': [c('list', 'get', '/udhaar/settings')],
    'PATCH /api/v1/udhaar/settings': [
      c('own', 'patch', '/udhaar/settings', { defaultPaymentTermDays: 9 }),
    ],
    'PATCH /api/v1/udhaar/parties/:id/terms': [
      c('b-id', 'patch', `/udhaar/parties/${B.party}/terms`, { paymentTermDays: 1 }),
    ],
    'GET /api/v1/udhaar/overview': [c('list', 'get', '/udhaar/overview')],
    'GET /api/v1/udhaar/parties': [
      c('list', 'get', '/udhaar/parties'),
      c('list', 'get', `/udhaar/parties?partyId=${B.party}`),
    ],
    'GET /api/v1/udhaar/parties/:id': [c('b-id', 'get', `/udhaar/parties/${B.party}`)],
    'GET /api/v1/udhaar/bills': [
      c('list', 'get', '/udhaar/bills'),
      c('list', 'get', `/udhaar/bills?partyId=${B.party}`),
    ],
    'PATCH /api/v1/udhaar/bills/:id/due-date': [
      c('b-id', 'patch', `/udhaar/bills/${B.sale}/due-date`, {
        dueDate: '2030-01-01',
        reason: 'cross-business attempt',
      }),
    ],
    'GET /api/v1/udhaar/bills/:id/due-date-history': [
      // An empty history for an id that is not A's is acceptable; it must leak nothing.
      c('list', 'get', `/udhaar/bills/${B.sale}/due-date-history`),
    ],
    'GET /api/v1/udhaar/on-account': [
      c('list', 'get', '/udhaar/on-account'),
      c('list', 'get', `/udhaar/on-account?partyId=${B.party}`),
    ],
    'POST /api/v1/udhaar/allocations': [
      c('b-id', 'post', '/udhaar/allocations', {
        paymentId: B.payment,
        allocations: [{ billId: B.sale, amount: '1' }],
      }),
    ],
    'GET /api/v1/udhaar/reconcile': [c('list', 'get', '/udhaar/reconcile')],
    // Voice and assistant (no AI key in tests: they must still leak nothing)
    'POST /api/v1/voice/interpret': [
      c('own', 'post', '/voice/interpret', { text: 'Business B Traders ka udhaar' }),
    ],
    'GET /api/v1/assistant/config': [c('list', 'get', '/assistant/config')],
    'POST /api/v1/assistant/session': [c('own', 'post', '/assistant/session', {})],
    'POST /api/v1/assistant/chat': [
      c('own', 'post', '/assistant/chat', { text: 'Sharma Kirana ka udhaar?' }),
    ],
    'POST /api/v1/assistant/confirm': [
      c('own', 'post', '/assistant/confirm', { conversationId: 'abcdefghijklmnop' }),
    ],
    'POST /api/v1/assistant/cancel': [
      c('own', 'post', '/assistant/cancel', { conversationId: 'abcdefghijklmnop' }),
    ],
    'POST /api/v1/assistant/tools/:name': [
      c('list', 'post', '/assistant/tools/get_recent_transactions', {}),
      c('list', 'post', '/assistant/tools/get_party_balance', { party: 'Sharma Kirana' }),
    ],
  };
}

/** B's owner, logged in to B explicitly (they may also have been added to A's team). */
async function loginB(): Promise<Agent> {
  const agent = request.agent(app);
  const res = await agent
    .post('/api/v1/auth/demo-login')
    .send({ phone: B.ownerPhone, businessId: B.businessId });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return agent;
}

const send = (agent: Agent, cs: Case) => {
  const r = agent[cs.method](cs.path).set('Idempotency-Key', newKey());
  return cs.body !== undefined ? r.send(cs.body) : r;
};

/**
 * B's ids or marker names found in a response. Ids the request itself carried are not counted:
 * echoing a caller's own input back (e.g. "party not found: <id>") reveals nothing about B.
 */
const leakedIds = (body: unknown, sent: Case | null = null) => {
  const text = JSON.stringify(body) ?? '';
  const own = sent ? cs2text(sent) : '';
  const ids = bIdList.filter((id) => text.includes(id) && !own.includes(id));
  return text.includes('BIZB') ? [...ids, 'BIZB name'] : ids;
};
const cs2text = (cs: Case) => cs.path + JSON.stringify(cs.body ?? {});

/** Expected "AI not configured" answers in tests (no Gemini key): safe, not server errors. */
const isAiUnavailable = (res: request.Response) =>
  res.status === 503 && res.body?.error?.code === 'AI_UNAVAILABLE';

describe('route coverage', () => {
  it('every protected route of the app has cross-business cases (new routes must be added)', () => {
    const routes = listRoutes();
    expect(routes.length).toBeGreaterThan(80);
    const m = matrix();
    const missing = routes.filter((r) => !PUBLIC_ROUTES.has(r) && !m[r]);
    expect(missing, `routes without isolation cases:\n${missing.join('\n')}`).toEqual([]);
    const stale = Object.keys(m).filter((k) => !routes.includes(k));
    expect(stale, 'matrix entries for routes that no longer exist').toEqual([]);
  });
});

describe('no session: every protected route refuses', () => {
  it('answers 401 without a session cookie, for every protected route and method', async () => {
    const failures: string[] = [];
    for (const [route, cases] of Object.entries(matrix())) {
      for (const cs of cases) {
        const res = await send(request(app), cs);
        if (res.status !== 401) failures.push(`${route} → ${res.status}`);
        const leaks = leakedIds(res.body, cs);
        if (leaks.length) failures.push(`${route} leaked ${leaks.join(',')}`);
      }
    }
    expect(failures).toEqual([]);
  });
});

describe("Business A's owner cannot reach Business B", () => {
  it('refuses every B id, leaks nothing, and leaves all of B unchanged', async () => {
    const before = await snapshotB(B.businessId);
    const failures: string[] = [];
    for (const [route, cases] of Object.entries(matrix())) {
      for (const cs of cases) {
        const res = await send(ownerA, cs);
        const label = `${route} [${cs.method.toUpperCase()} ${cs.path}]`;
        if (cs.kind === 'b-id' && (res.status < 400 || res.status >= 500))
          failures.push(
            `${label}: expected 4xx, got ${res.status} ${JSON.stringify(res.body).slice(0, 160)}`,
          );
        if (cs.kind === 'list' && res.status !== 200)
          failures.push(
            `${label}: expected 200, got ${res.status} ${JSON.stringify(res.body).slice(0, 160)}`,
          );
        if (res.status >= 500 && !isAiUnavailable(res))
          failures.push(`${label}: server error ${res.status}`);
        const leaks = leakedIds(res.body, cs);
        if (leaks.length) failures.push(`${label}: response contains B ids ${leaks.join(',')}`);
      }
    }
    expect(failures).toEqual([]);
    expect(await snapshotB(B.businessId)).toBe(before);
  });

  it('a stolen preview token from B cannot be confirmed by A', async () => {
    const ownerB = await loginB();
    const preview = await ownerB.post('/api/v1/sales/preview').send(saleBody());
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const planPreview = await ownerB
      .post('/api/v1/plans/preview')
      .send({ operations: [{ type: 'SALE', ...saleBody() }] });
    expect(planPreview.status, JSON.stringify(planPreview.body)).toBe(200);
    const before = await snapshotB(B.businessId);
    const sale = await ownerA
      .post('/api/v1/sales')
      .set('Idempotency-Key', newKey())
      .send(preview.body.data.confirm);
    expect(sale.status).toBeGreaterThanOrEqual(400);
    const plan = await ownerA
      .post('/api/v1/plans')
      .set('Idempotency-Key', newKey())
      .send(planPreview.body.data.confirm);
    expect(plan.status).toBeGreaterThanOrEqual(400);
    expect(await snapshotB(B.businessId)).toBe(before);
    // Positive control: B's own owner can confirm it.
    const ok = await ownerB
      .post('/api/v1/sales')
      .set('Idempotency-Key', newKey())
      .send(preview.body.data.confirm);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it("B's owner sees B's data (positive control: the ids used above are real)", async () => {
    const ownerB = await loginB();
    expect((await ownerB.get(`/api/v1/parties/${B.party}`)).status).toBe(200);
    expect((await ownerB.get(`/api/v1/audits/${B.audit}`)).status).toBe(200);
    expect((await ownerB.get(`/api/v1/transactions/${B.sale}`)).status).toBe(200);
    const detail = await ownerB.get(`/api/v1/udhaar/parties/${B.party}`);
    expect(detail.status).toBe(200);
    // The leak detector works: B's own data, read by B, is flagged by it.
    expect(leakedIds(detail.body)).toContain(B.sale);
    expect(leakedIds(detail.body)).toContain('BIZB name');
  });
});

describe('forged sessions and client-supplied business ids', () => {
  const me = (cookie: string) => request(app).get('/api/v1/parties').set('Cookie', cookie);

  it("a session token edited to name B's business is refused", async () => {
    const session = await db.session.findFirstOrThrow({
      where: { userId: ownerAUserId, businessId: aBusinessId, revokedAt: null },
    });
    const forged = signToken(
      'session',
      { sub: ownerAUserId, bid: B.businessId, sid: session.id },
      TEST_SECRET,
      600,
    );
    expect((await me(`bb_session=${forged}`)).status).toBe(401);
  });

  it('tokens without a session id or without a business are refused (missing business context)', async () => {
    const noSid = signToken('session', { sub: ownerAUserId, bid: aBusinessId }, TEST_SECRET, 600);
    const noBid = signToken(
      'session',
      { sub: ownerAUserId, sid: 'x'.repeat(22) },
      TEST_SECRET,
      600,
    );
    const wrongKey = signToken(
      'session',
      { sub: ownerAUserId, bid: aBusinessId, sid: 'x'.repeat(22) },
      'not-the-server-secret-'.padEnd(40, 'z'),
      600,
    );
    for (const t of [noSid, noBid, wrongKey])
      expect((await me(`bb_session=${t}`)).status).toBe(401);
  });

  it('a businessId sent in the body, query or a header is refused, never used', async () => {
    const before = await snapshotB(B.businessId);
    const attempts = [
      ownerA.get(`/api/v1/parties?businessId=${B.businessId}`),
      ownerA.get(`/api/v1/udhaar/overview?business_id=${B.businessId}`),
      ownerA.get('/api/v1/transactions').set('X-Business-Id', B.businessId),
      ownerA
        .post('/api/v1/parties')
        .send({ name: 'Planted', type: 'CUSTOMER', businessId: B.businessId }),
      ownerA
        .patch('/api/v1/udhaar/settings')
        .send({ defaultPaymentTermDays: 1, businessId: B.businessId }),
      ownerA.post('/api/v1/sales/preview').send({ ...saleBody(), businessId: B.businessId }),
    ];
    for (const res of await Promise.all(attempts)) {
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(await db.party.count({ where: { name: 'Planted' } })).toBe(0);
    expect(await snapshotB(B.businessId)).toBe(before);
  });

  it('logging in to a business the user is not a member of is refused', async () => {
    const res = await request(app)
      .post('/api/v1/auth/demo-login')
      .send({ phone: DEMO.owner.phone, businessId: B.businessId });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});
