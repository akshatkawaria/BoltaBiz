import { addMemberSchema, idSchema, resetMemberPasswordSchema } from '@boltabiz/shared';
import type { ActorContext } from '../../lib/context.js';
import { AppError } from '../../lib/errors.js';
import { hashPassword } from '../../lib/password.js';
import { revokeUserSessions } from '../../lib/sessions.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';

/** People who can sign in to this business. Owner only; passwords are never returned. */
export async function listMembers(db: Db, businessId: string) {
  const members = await db.membership.findMany({
    where: { businessId },
    include: { user: { select: { id: true, name: true, phone: true, passwordHash: true } } },
    orderBy: [{ role: 'asc' }, { user: { name: 'asc' } }],
  });
  return members.map((m) => ({
    userId: m.user.id,
    name: m.user.name,
    phone: m.user.phone,
    role: m.role,
    hasPassword: m.user.passwordHash !== null,
  }));
}

/**
 * Adds a person to the business. A phone number that already has an account elsewhere is linked
 * to this business without changing that person's existing password.
 */
export async function addMember(db: Db, actor: ActorContext, raw: unknown) {
  const input = parseInput(addMemberSchema, raw);
  return db.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({
      where: { phone: input.phone },
      select: { id: true, passwordHash: true, memberships: { select: { businessId: true } } },
    });
    if (existing?.memberships.some((m) => m.businessId === actor.businessId)) {
      throw new AppError('CONFLICT', 'This phone number is already in your team');
    }
    const userId = existing
      ? existing.id
      : (
          await tx.user.create({
            data: {
              phone: input.phone,
              name: input.name,
              passwordHash: await hashPassword(input.password),
            },
            select: { id: true },
          })
        ).id;
    // Someone who already belongs to another business keeps their own credentials: setting
    // their password here would hand this owner a login to that other business.
    if (existing && !existing.passwordHash && existing.memberships.length === 0) {
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash: await hashPassword(input.password) },
      });
    }
    await tx.membership.create({
      data: { businessId: actor.businessId, userId, role: input.role },
    });
    return { userId };
  });
}

/** The owner sets a new password for a staff member (e.g. a forgotten one). */
export async function resetMemberPassword(
  db: Db,
  actor: ActorContext,
  rawId: unknown,
  raw: unknown,
) {
  const userId = parseInput(idSchema, rawId);
  const input = parseInput(resetMemberPasswordSchema, raw);
  const membership = await db.membership.findUnique({
    where: { userId_businessId: { userId, businessId: actor.businessId } },
    select: { role: true },
  });
  if (!membership) throw new AppError('NOT_FOUND', 'Not a member of this business');
  if (membership.role === 'OWNER' && userId !== actor.userId) {
    throw new AppError('FORBIDDEN', 'Owners change their own password from their account');
  }
  // A person who also works for another business changes their own password: resetting it here
  // would give this owner access to that business.
  const elsewhere = await db.membership.count({
    where: { userId, businessId: { not: actor.businessId } },
  });
  if (elsewhere > 0) {
    throw new AppError(
      'FORBIDDEN',
      'This person also belongs to another business; they must change it themselves',
    );
  }
  await db.user.update({
    where: { id: userId },
    data: { passwordHash: await hashPassword(input.password) },
  });
  // The old password's sessions end: a reset is often done because the phone was lost.
  await revokeUserSessions(db, userId);
}
