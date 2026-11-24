import { demoLoginSchema } from '@boltabiz/shared';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';

/**
 * Demo login: a seeded user identified by phone number, no password or OTP.
 * Only mounted when DEMO_LOGIN_ENABLED is true. Real phone authentication replaces this later.
 */
export async function demoLogin(db: Db, raw: unknown): Promise<ActorContext> {
  const input = parseInput(demoLoginSchema, raw);
  const user = await db.user.findUnique({
    where: { phone: input.phone },
    select: { id: true, memberships: { select: { businessId: true, role: true } } },
  });
  if (!user || user.memberships.length === 0) {
    throw new AppError('UNAUTHENTICATED', 'No demo account with this phone number');
  }

  const membership = input.businessId
    ? user.memberships.find((m) => m.businessId === input.businessId)
    : user.memberships.length === 1
      ? user.memberships[0]
      : undefined;
  if (!membership) {
    throw new AppError(
      'VALIDATION_ERROR',
      input.businessId ? 'You are not a member of that business' : 'Choose a business to log in to',
      { businessIds: user.memberships.map((m) => m.businessId) },
    );
  }
  return { userId: user.id, businessId: membership.businessId, role: membership.role };
}

/** Accounts offered on the demo login screen. */
export async function listDemoAccounts(db: Db) {
  const memberships = await db.membership.findMany({
    include: { user: true, business: true },
    orderBy: [{ business: { name: 'asc' } }, { role: 'asc' }],
    take: 20,
  });
  return memberships.map((m) => ({
    phone: m.user.phone,
    name: m.user.name,
    role: m.role,
    businessId: m.businessId,
    businessName: m.business.name,
  }));
}

export async function currentSession(db: Db, actor: ActorContext) {
  const membership = await db.membership.findUniqueOrThrow({
    where: { userId_businessId: { userId: actor.userId, businessId: actor.businessId } },
    include: { user: true, business: true },
  });
  return {
    user: { id: membership.user.id, name: membership.user.name, phone: membership.user.phone },
    business: { id: membership.business.id, name: membership.business.name },
    role: membership.role,
  };
}
