import { ApiClientError } from '../../api/client';
import { post, api } from '../../api/http';
import type { AuditView, QtyView } from '../../api/types';
import { formatInUnit, formatQty } from '../../lib/format';

/**
 * Opens the godown's audit in progress, or starts one. Returns the audit id and whether an
 * existing audit was reused (the API answers 409 with its id).
 */
export async function openAudit(godownId: string): Promise<{ id: string; reused: boolean }> {
  try {
    const res = await post<AuditView>('/audits', { godownId });
    return { id: res.data.id, reused: false };
  } catch (e) {
    const details =
      e instanceof ApiClientError ? (e.details as { auditId?: string } | undefined) : undefined;
    if (e instanceof ApiClientError && e.code === 'CONFLICT' && details?.auditId) {
      return { id: details.auditId, reused: true };
    }
    throw e;
  }
}

export type CountInput = { itemId: string; quantity: string; unitId: string };

export async function addCounts(
  auditId: string,
  lines: CountInput[],
  source: 'MANUAL' | 'VOICE' = 'MANUAL',
  voiceText?: string,
): Promise<AuditView> {
  const res = await api<AuditView>('PUT', `/audits/${auditId}/counts`, {
    body: { lines, source, ...(voiceText && { voiceText }) },
  });
  return res.data;
}

/** "−2 bori + 10 kg · −90 kg · −0.9 quintal": in every unit set up for the product (bags whole). */
export function formatAllUnits(q: QtyView, opts: { signed?: boolean } = {}): string {
  return q.inUnits.map((u) => formatInUnit(u.quantity, u.unit, u.packages, opts)).join(' · ');
}

/** The bag unit (bori/katta) quantity, or the base quantity when the product has no bag unit. */
export function primaryUnit(q: QtyView, baseUnit: string): string {
  const bag = q.inUnits.find((u) => u.unit !== baseUnit && u.unit !== 'quintal') ?? q.inUnits[0];
  return bag
    ? formatInUnit(bag.quantity, bag.unit, bag.packages)
    : `${formatQty(q.base)} ${baseUnit}`;
}
