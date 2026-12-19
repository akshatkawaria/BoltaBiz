import { changePasswordSchema, demoLoginSchema, passwordLoginSchema } from '@boltabiz/shared';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import { parseInput } from '../../lib/validation.js';

/**
 * Demo login: a seeded user identified by phone number, no password or OTP.
 * Only mounted when DEMO_LOGIN_ENABLED is true. Real phone authentication replaces this later.
 */
export async function demoLogin(db: Db, raw: unknown): Promise<ActorContext> {
  const input = parseInput(demoLoginSchema, raw);
  const user = await db.user.findUnique({
    where: { phone: input.phone },
    select: {
      id: true,
      passwordHash: true,
      memberships: { select: { businessId: true, role: true } },
    },
  });
  // Only passwordless demo accounts: an account with a password always needs that password,
  // even where demo login is enabled.
  if (!user || user.passwordHash !== null || user.memberships.length === 0) {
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

function chooseMembership(
  memberships: { businessId: string; role: ActorContext['role']; business?: { name: string } }[],
  businessId: string | undefined,
) {
  const membership = businessId
    ? memberships.find((m) => m.businessId === businessId)
    : memberships.length === 1
      ? memberships[0]
      : undefined;
  if (!membership) {
    throw new AppError(
      'VALIDATION_ERROR',
      businessId ? 'You are not a member of that business' : 'Choose a business to log in to',
      {
        businessIds: memberships.map((m) => m.businessId),
        // Names only after the password was verified (password login passes them).
        businesses: memberships.flatMap((m) =>
          m.business ? [{ id: m.businessId, name: m.business.name }] : [],
        ),
      },
    );
  }
  return membership;
}

/** Wrong passwords in a row before an account is locked, and for how long. */
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

/** Counts a wrong password atomically; at the limit the account locks briefly and the count resets. */
async function recordFailedLogin(db: Db, userId: string) {
  const { failedLoginCount } = await db.user.update({
    where: { id: userId },
    data: { failedLoginCount: { increment: 1 } },
    select: { failedLoginCount: true },
  });
  if (failedLoginCount >= MAX_FAILED_LOGINS) {
    await db.user.update({
      where: { id: userId },
      data: { failedLoginCount: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) },
    });
  }
}

/**
 * Phone + password login. The same error (and the same hashing work) for an unknown phone and a
 * wrong password, so the response does not reveal which phone numbers have accounts.
 */
export async function passwordLogin(db: Db, raw: unknown): Promise<ActorContext> {
  const input = parseInput(passwordLoginSchema, raw);
  const user = await db.user.findUnique({
    where: { phone: input.phone },
    select: {
      id: true,
      passwordHash: true,
      lockedUntil: true,
      memberships: {
        select: { businessId: true, role: true, business: { select: { name: true } } },
      },
    },
  });
  // A locked account is not even checked, so guessing during the lock teaches nothing.
  if (user?.lockedUntil && user.lockedUntil > new Date()) {
    throw new AppError(
      'RATE_LIMITED',
      'Too many wrong passwords for this account. Try again in a few minutes.',
    );
  }
  const ok = await verifyPassword(input.password, user?.passwordHash ?? null);
  if (user && user.passwordHash && !ok) await recordFailedLogin(db, user.id);
  if (!user || !ok || user.memberships.length === 0) {
    throw new AppError('UNAUTHENTICATED', 'Wrong phone number or password');
  }
  await db.user.update({
    where: { id: user.id },
    data: { failedLoginCount: 0, lockedUntil: null },
  });
  const membership = chooseMembership(user.memberships, input.businessId);
  return { userId: user.id, businessId: membership.businessId, role: membership.role };
}

/** Sets the signed-in user's own password; the current one is required once one exists. */
export async function changeOwnPassword(db: Db, actor: ActorContext, raw: unknown): Promise<void> {
  const input = parseInput(changePasswordSchema, raw);
  const user = await db.user.findUniqueOrThrow({
    where: { id: actor.userId },
    select: { passwordHash: true },
  });
  if (
    user.passwordHash &&
    !(await verifyPassword(input.currentPassword ?? '', user.passwordHash))
  ) {
    throw new AppError('FORBIDDEN', 'The current password is wrong');
  }
  await db.user.update({
    where: { id: actor.userId },
    data: { passwordHash: await hashPassword(input.newPassword) },
  });
}

/** Accounts offered on the demo login screen. */
export async function listDemoAccounts(db: Db) {
  // Only passwordless demo accounts; real users' names and phones are never listed.
  const memberships = await db.membership.findMany({
    where: { user: { passwordHash: null } },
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
