import {
  AGEING_BUCKETS,
  udhaarListSchema,
  type AgeingBucket,
  type UdhaarSide,
} from '@boltabiz/shared';
import { addDays, ageingBucket, daysOverdue, localDate } from '../../domain/businessDate.js';
import { sum, type Dec } from '../../domain/decimal.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { loadBills, loadPayments, type Bill, type OpenPayment } from './openItems.js';
import { billDto, businessClock, paymentDto } from './udhaar.service.js';

/** "Due soon" = due today or within the next 7 days. */
export const DUE_SOON_DAYS = 7;

type Clock = { today: string; timezone: string };

const isOverdue = (b: Bill, today: string) => (daysOverdue(b.dueDate, today) ?? 0) > 0;
const isDueSoon = (b: Bill, today: string) =>
  b.dueDate !== null && b.dueDate >= today && b.dueDate <= addDays(today, DUE_SOON_DAYS);

const money = (d: Dec) => d.toFixed(2);

function ageing(bills: readonly Bill[], today: string) {
  return AGEING_BUCKETS.map((bucket) => {
    const inBucket = bills.filter((b) => ageingBucket(b.dueDate, today) === bucket);
    return {
      bucket,
      amount: money(sum(inBucket.map((b) => b.outstanding))),
      bills: inBucket.length,
    };
  });
}

/** One side (receivable or payable) of one party. */
function partySummary(
  side: UdhaarSide,
  open: readonly Bill[],
  payments: readonly OpenPayment[],
  clock: Clock,
) {
  const billsOutstanding = sum(open.map((b) => b.outstanding));
  const onAccount = sum(payments.map((p) => p.unallocated));
  const overdueBills = open.filter((b) => isOverdue(b, clock.today));
  const dueDates = open.flatMap((b) => (b.dueDate ? [b.dueDate] : [])).sort();
  const upcoming = dueDates.filter((d) => d >= clock.today);
  const last = payments.at(-1);
  return {
    side,
    outstanding: money(billsOutstanding.minus(onAccount)),
    billsOutstanding: money(billsOutstanding),
    onAccount: money(onAccount),
    overdue: money(sum(overdueBills.map((b) => b.outstanding))),
    dueSoon: money(sum(open.filter((b) => isDueSoon(b, clock.today)).map((b) => b.outstanding))),
    openBills: open.length,
    overdueBills: overdueBills.length,
    noDueDateBills: open.filter((b) => b.dueDate === null).length,
    nextDueDate: upcoming[0] ?? null,
    oldestDueDate: dueDates[0] ?? null,
    oldestUnpaidBillDate: open[0] ? localDate(open[0].occurredAt, clock.timezone) : null,
    maxDaysOverdue: Math.max(0, ...overdueBills.map((b) => daysOverdue(b.dueDate, clock.today)!)),
    lastPaymentDate: last ? localDate(last.occurredAt, clock.timezone) : null,
  };
}

type Loaded = { bills: Bill[]; open: Bill[]; payments: OpenPayment[]; clock: Clock };

async function loadAll(db: Db, businessId: string, now?: Date): Promise<Loaded> {
  const [clock, bills, payments] = await Promise.all([
    businessClock(db, businessId, now),
    loadBills(db, businessId),
    loadPayments(db, businessId),
  ]);
  return { clock, bills, payments, open: bills.filter((b) => b.outstanding.gt(0)) };
}

/** The Udhaar overview: totals, overdue, due soon, ageing, for both sides. */
export async function udhaarOverview(db: Db, businessId: string, now?: Date) {
  const { clock, open, payments } = await loadAll(db, businessId, now);
  const side = (s: UdhaarSide) => {
    const bills = open.filter((b) => b.side === s);
    const pays = payments.filter((p) => p.side === s);
    const billsOutstanding = sum(bills.map((b) => b.outstanding));
    const onAccount = sum(pays.map((p) => p.unallocated));
    const overdue = bills.filter((b) => isOverdue(b, clock.today));
    const soon = bills.filter((b) => isDueSoon(b, clock.today));
    return {
      total: money(billsOutstanding.minus(onAccount)),
      billsOutstanding: money(billsOutstanding),
      onAccount: money(onAccount),
      overdue: money(sum(overdue.map((b) => b.outstanding))),
      overdueParties: new Set(overdue.map((b) => b.partyId)).size,
      dueSoon: money(sum(soon.map((b) => b.outstanding))),
      dueSoonParties: new Set(soon.map((b) => b.partyId)).size,
      parties: new Set(bills.map((b) => b.partyId)).size,
      ageing: ageing(bills, clock.today),
    };
  };
  const partyNames = new Map(
    (
      await db.party.findMany({
        where: { businessId, id: { in: [...new Set(open.map((b) => b.partyId))] } },
        select: { id: true, name: true },
      })
    ).map((p) => [p.id, p.name]),
  );
  const upcomingSupplierBills = open
    .filter((b) => b.side === 'PAYABLE' && b.dueDate !== null && b.dueDate >= clock.today)
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))
    .slice(0, 5)
    .map((b) => ({ ...billDto(b, clock), partyName: partyNames.get(b.partyId) ?? '' }));
  return {
    today: clock.today,
    timezone: clock.timezone,
    dueSoonDays: DUE_SOON_DAYS,
    receivable: side('RECEIVABLE'),
    payable: side('PAYABLE'),
    upcomingSupplierBills,
  };
}

const SORTS = {
  outstanding: (a: Row, b: Row) => Number(b.outstanding) - Number(a.outstanding),
  overdue: (a: Row, b: Row) =>
    Number(b.overdue) - Number(a.overdue) || b.maxDaysOverdue - a.maxDaysOverdue,
  oldest: (a: Row, b: Row) =>
    (a.oldestUnpaidBillDate ?? '9999').localeCompare(b.oldestUnpaidBillDate ?? '9999'),
  due: (a: Row, b: Row) => (a.nextDueDate ?? '9999').localeCompare(b.nextDueDate ?? '9999'),
  name: (a: Row, b: Row) => a.name.localeCompare(b.name),
};
type Row = ReturnType<typeof partySummary> & {
  partyId: string;
  name: string;
  phone: string | null;
  type: string;
};

/** Customers (receivable) or suppliers (payable) with what they owe / we owe. */
export async function udhaarParties(db: Db, businessId: string, raw: unknown, now?: Date) {
  const q = parseInput(udhaarListSchema, raw);
  const { clock, open, payments } = await loadAll(db, businessId, now);
  const bills = open.filter((b) => b.side === q.side);
  const pays = payments.filter((p) => p.side === q.side);
  const partyIds = new Set([
    ...bills.map((b) => b.partyId),
    ...pays.filter((p) => p.unallocated.gt(0)).map((p) => p.partyId),
  ]);
  const needle = q.q?.toLowerCase();
  const parties = await db.party.findMany({
    where: {
      businessId,
      id: { in: [...partyIds].filter((id) => !q.partyId || id === q.partyId) },
    },
    select: { id: true, name: true, phone: true, type: true, aliases: true },
  });
  const rows: Row[] = parties
    .filter(
      (p) =>
        !needle ||
        p.name.toLowerCase().includes(needle) ||
        (p.phone ?? '').includes(needle) ||
        p.aliases.some((a) => a.toLowerCase().includes(needle)),
    )
    .map((p) => {
      const mine = bills.filter((b) => b.partyId === p.id);
      return {
        partyId: p.id,
        name: p.name,
        phone: p.phone,
        type: p.type,
        ...partySummary(
          q.side,
          mine,
          payments.filter((x) => x.side === q.side && x.partyId === p.id),
          clock,
        ),
        buckets: [...new Set(mine.map((b) => ageingBucket(b.dueDate, clock.today)))],
      };
    })
    .filter((r) => !q.bucket || r.buckets.includes(q.bucket))
    .sort((a, b) => SORTS[q.sort](a, b) || a.name.localeCompare(b.name));
  const start = (q.page - 1) * q.limit;
  return {
    today: clock.today,
    side: q.side,
    total: rows.length,
    page: q.page,
    limit: q.limit,
    parties: rows.slice(start, start + q.limit),
  };
}

/** Bills with party names, for ageing drill-downs: one side, optionally one bucket. */
export async function udhaarBills(
  db: Db,
  businessId: string,
  q: { side?: UdhaarSide; bucket?: AgeingBucket; partyId?: string; open: boolean },
  now?: Date,
) {
  const clock = await businessClock(db, businessId, now);
  const bills = (
    await loadBills(db, businessId, {
      ...(q.partyId && { partyIds: [q.partyId] }),
      openOnly: q.open,
    })
  ).filter(
    (b) =>
      (!q.side || b.side === q.side) &&
      (!q.bucket || (b.outstanding.gt(0) && ageingBucket(b.dueDate, clock.today) === q.bucket)),
  );
  const names = new Map(
    (
      await db.party.findMany({
        where: { businessId, id: { in: [...new Set(bills.map((b) => b.partyId))] } },
        select: { id: true, name: true, phone: true },
      })
    ).map((p) => [p.id, p]),
  );
  return {
    today: clock.today,
    bills: bills.map((b) => ({
      ...billDto(b, clock),
      partyName: names.get(b.partyId)?.name ?? '',
      partyPhone: names.get(b.partyId)?.phone ?? null,
    })),
  };
}

/** One party: both sides, every bill with the payments that settled it, and payments. */
export async function udhaarPartyDetail(db: Db, businessId: string, partyId: string, now?: Date) {
  const party = await db.party.findUnique({
    where: { businessId_id: { businessId, id: partyId } },
    select: {
      id: true,
      name: true,
      phone: true,
      type: true,
      balance: true,
      paymentTermDays: true,
      whatsappOptOut: true,
      whatsappOptOutReason: true,
      whatsappOptInAt: true,
    },
  });
  if (!party) throw new AppError('NOT_FOUND', 'Party not found');
  const [clock, bills, payments, allocations] = await Promise.all([
    businessClock(db, businessId, now),
    loadBills(db, businessId, { partyIds: [partyId] }),
    loadPayments(db, businessId, { partyIds: [partyId] }),
    db.paymentAllocation.findMany({
      where: { businessId, payment: { partyId } },
      include: {
        payment: { select: { voucherNo: true, occurredAt: true, status: true, type: true } },
        bill: { select: { voucherNo: true, status: true } },
      },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  const open = bills.filter((b) => b.outstanding.gt(0));
  const sides = (['RECEIVABLE', 'PAYABLE'] as const).map((s) =>
    partySummary(
      s,
      open.filter((b) => b.side === s),
      payments.filter((p) => p.side === s),
      clock,
    ),
  );
  const alloc = (a: (typeof allocations)[number]) => ({
    id: a.id,
    paymentId: a.paymentId,
    billId: a.billId,
    amount: a.amount.toFixed(2),
    paymentVoucherNo: a.payment.voucherNo,
    paymentDate: localDate(a.payment.occurredAt, clock.timezone),
    billVoucherNo: a.bill.voucherNo,
    /** An allocation counts only while both its payment and its bill are posted. */
    active: a.payment.status === 'POSTED' && a.bill.status === 'POSTED',
  });
  return {
    today: clock.today,
    party: {
      ...party,
      balance: party.balance.toFixed(2),
      whatsappOptInAt: party.whatsappOptInAt?.toISOString() ?? null,
    },
    sides: sides.filter((s) => s.openBills > 0 || s.onAccount !== '0.00' || party.type === 'BOTH'),
    bills: [...bills].reverse().map((b) => ({
      ...billDto(b, clock),
      allocations: allocations.filter((a) => a.billId === b.id).map(alloc),
    })),
    payments: [...payments].reverse().map((p) => ({
      ...paymentDto(p, clock.timezone),
      allocations: allocations.filter((a) => a.paymentId === p.id).map(alloc),
    })),
  };
}
