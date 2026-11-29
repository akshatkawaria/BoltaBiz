import {
  buildReminderMessage,
  normalizeIndianMobile,
  whatsappDraftQuerySchema,
  whatsappLink,
  whatsappPreferenceSchema,
  whatsappRecordSchema,
} from '@boltabiz/shared';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { loadBills, loadPayments } from '../udhaar/openItems.js';
import { sidesByParty } from '../udhaar/udhaar.service.js';

export type BlockedReason = 'OPTED_OUT' | 'NO_PHONE' | 'INVALID_PHONE' | 'NOTHING_DUE';

async function loadParty(db: Db, businessId: string, partyId: string) {
  const party = await db.party.findUnique({
    where: { businessId_id: { businessId, id: partyId } },
    select: {
      id: true,
      name: true,
      phone: true,
      whatsappOptOut: true,
      whatsappOptOutReason: true,
      whatsappOptInAt: true,
    },
  });
  if (!party) throw new AppError('NOT_FOUND', 'Party not found');
  return party;
}

/**
 * Drafts a payment reminder for a customer (receivable side): facts, a polite message in Hindi
 * or English, and the official click-to-chat link. Sends nothing and records nothing.
 */
export async function whatsappDraft(db: Db, businessId: string, raw: unknown) {
  const q = parseInput(whatsappDraftQuerySchema, raw);
  const [party, business, bills, payments] = await Promise.all([
    loadParty(db, businessId, q.partyId),
    db.business.findUniqueOrThrow({ where: { id: businessId }, select: { name: true } }),
    loadBills(db, businessId, { partyIds: [q.partyId], openOnly: true }),
    loadPayments(db, businessId, { partyIds: [q.partyId] }),
  ]);
  const receivable = bills.filter((b) => b.side === 'RECEIVABLE');
  if (q.billId && !receivable.some((b) => b.id === q.billId))
    throw new AppError('VALIDATION_ERROR', 'That bill is not an open bill of this customer');
  const total = sidesByParty(bills, payments).get(party.id)?.RECEIVABLE.net;
  const chosen = q.billId ? receivable.filter((b) => b.id === q.billId) : receivable;
  const phone = normalizeIndianMobile(party.phone);
  const blockedReason: BlockedReason | null = party.whatsappOptOut
    ? 'OPTED_OUT'
    : !total || total.lte(0) || chosen.length === 0
      ? 'NOTHING_DUE'
      : !phone.ok
        ? phone.reason === 'MISSING'
          ? 'NO_PHONE'
          : 'INVALID_PHONE'
        : null;
  const message =
    blockedReason === 'OPTED_OUT' || blockedReason === 'NOTHING_DUE'
      ? ''
      : buildReminderMessage({
          lang: q.lang,
          businessName: business.name,
          partyName: party.name,
          bills: chosen.map((b) => ({
            voucherNo: b.voucherNo,
            outstanding: b.outstanding.toFixed(2),
            dueDate: b.dueDate,
          })),
          totalOutstanding: total!.toFixed(2),
        });
  return {
    party: { id: party.id, name: party.name, phone: party.phone },
    phone: phone.ok
      ? { valid: true, display: phone.display }
      : { valid: false, reason: phone.reason },
    optedOut: party.whatsappOptOut,
    optOutReason: party.whatsappOptOutReason,
    consentRecordedAt: party.whatsappOptInAt?.toISOString() ?? null,
    blockedReason,
    lang: q.lang,
    totalOutstanding: total?.toFixed(2) ?? '0.00',
    bills: chosen.map((b) => ({
      id: b.id,
      voucherNo: b.voucherNo,
      outstanding: b.outstanding.toFixed(2),
      dueDate: b.dueDate,
    })),
    message,
    /** Null when the message cannot be prepared (see blockedReason). */
    link: blockedReason === null && phone.ok ? whatsappLink(phone.waNumber, message) : null,
  };
}

/**
 * Records that a reminder was prepared, or that WhatsApp was opened with it. BoltaBiz cannot
 * know whether it was sent or delivered, and never claims so.
 */
export async function recordWhatsapp(db: Db, actor: ActorContext, raw: unknown) {
  const input = parseInput(whatsappRecordSchema, raw);
  const party = await loadParty(db, actor.businessId, input.partyId);
  if (party.whatsappOptOut)
    throw new AppError('CONFLICT', 'This customer has opted out of WhatsApp reminders');
  const phone = normalizeIndianMobile(party.phone);
  if (input.event === 'OPENED' && !phone.ok)
    throw new AppError('VALIDATION_ERROR', 'This customer has no valid Indian mobile number');
  if (input.reminderId) {
    const r = await db.reminder.findFirst({
      where: { businessId: actor.businessId, id: input.reminderId, partyId: party.id },
      select: { id: true },
    });
    if (!r) throw new AppError('NOT_FOUND', 'Reminder not found for this customer');
  }
  if (input.billId) {
    const [bill] = await loadBills(db, actor.businessId, { billIds: [input.billId] });
    if (!bill || bill.partyId !== party.id)
      throw new AppError('VALIDATION_ERROR', 'That bill is not a bill of this customer');
  }
  const [bills, payments] = await Promise.all([
    loadBills(db, actor.businessId, { partyIds: [party.id], openOnly: true }),
    loadPayments(db, actor.businessId, { partyIds: [party.id] }),
  ]);
  const outstanding = sidesByParty(bills, payments).get(party.id)?.[input.side].net;
  const f = await db.followUp.create({
    data: {
      businessId: actor.businessId,
      partyId: party.id,
      side: input.side,
      billId: input.billId ?? null,
      reminderId: input.reminderId ?? null,
      action: input.event === 'OPENED' ? 'WHATSAPP_OPENED' : 'WHATSAPP_PREPARED',
      channel: 'WHATSAPP',
      note: input.message,
      outstanding: (outstanding ?? 0).toFixed(2),
      createdById: actor.userId,
    },
  });
  return { id: f.id, action: f.action };
}

/**
 * Opt out (anyone can record a customer's request) or opt back in / record consent (owner only,
 * so a request to stop is never undone by mistake).
 */
export async function setWhatsappPreference(
  db: Db,
  actor: ActorContext,
  partyId: string,
  raw: unknown,
) {
  const input = parseInput(whatsappPreferenceSchema, raw);
  const party = await loadParty(db, actor.businessId, partyId);
  const undoingOptOut = input.optOut === false && party.whatsappOptOut;
  if ((undoingOptOut || input.optIn !== undefined) && actor.role !== 'OWNER')
    throw new AppError(
      'FORBIDDEN',
      'Only the owner can turn WhatsApp reminders back on or record consent',
    );
  const now = new Date();
  const updated = await db.party.update({
    where: { businessId_id: { businessId: actor.businessId, id: partyId } },
    data: {
      ...(input.optOut === true && {
        whatsappOptOut: true,
        whatsappOptOutAt: now,
        whatsappOptOutReason: input.reason ?? null,
        whatsappOptInAt: null,
      }),
      ...(input.optOut === false && {
        whatsappOptOut: false,
        whatsappOptOutAt: null,
        whatsappOptOutReason: null,
      }),
      ...(input.optIn === true && input.optOut !== true && { whatsappOptInAt: now }),
      ...(input.optIn === false && { whatsappOptInAt: null }),
    },
    select: { whatsappOptOut: true, whatsappOptOutReason: true, whatsappOptInAt: true },
  });
  return {
    partyId,
    optedOut: updated.whatsappOptOut,
    optOutReason: updated.whatsappOptOutReason,
    consentRecordedAt: updated.whatsappOptInAt?.toISOString() ?? null,
  };
}
