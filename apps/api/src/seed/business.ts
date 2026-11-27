import type { CreateUnitInput } from '@boltabiz/shared';
import { hashPassword } from '../lib/password.js';
import type { Db } from '../lib/prisma.js';
import { createGodown, createUnit } from '../modules/catalog/catalog.service.js';

/** The units every grain trader uses; bag sizes are set per product. */
export const STANDARD_UNITS: CreateUnitInput[] = [
  {
    code: 'kg',
    name: 'Kilogram',
    nameHi: 'किलो',
    kind: 'MASS',
    aliases: ['kilo', 'kilogram', 'किलोग्राम'],
  },
  { code: 'quintal', name: 'Quintal', nameHi: 'क्विंटल', kind: 'MASS', aliases: ['kuntal', 'qtl'] },
  { code: 'bori', name: 'Bori', nameHi: 'बोरी', kind: 'COUNT', aliases: ['bora', 'bag', 'बोरा'] },
  { code: 'katta', name: 'Katta', nameHi: 'कट्टा', kind: 'COUNT', aliases: ['kattā'] },
];

export type NewBusiness = {
  businessName: string;
  ownerName: string;
  ownerPhone: string;
  ownerPassword: string;
  godownName?: string;
};

/**
 * Creates a real (non-demo) business with its owner, the standard units and one godown.
 * An existing user with this phone becomes the owner; their password is replaced only if they
 * had none.
 */
export async function createBusiness(db: Db, input: NewBusiness) {
  const passwordHash = await hashPassword(input.ownerPassword);
  const business = await db.business.create({ data: { name: input.businessName } });
  const existing = await db.user.findUnique({ where: { phone: input.ownerPhone } });
  const user = existing
    ? existing.passwordHash
      ? existing
      : await db.user.update({ where: { id: existing.id }, data: { passwordHash } })
    : await db.user.create({
        data: { phone: input.ownerPhone, name: input.ownerName, passwordHash },
      });
  await db.membership.create({ data: { businessId: business.id, userId: user.id, role: 'OWNER' } });
  for (const unit of STANDARD_UNITS) await createUnit(db, business.id, unit);
  await createGodown(db, business.id, { code: 'G1', name: input.godownName ?? 'Main Godown' });
  return { businessId: business.id, ownerId: user.id };
}
