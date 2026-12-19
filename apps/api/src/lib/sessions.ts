import { randomBytes } from 'node:crypto';
import type { ActorContext } from './context.js';
import type { Db } from './prisma.js';

/**
 * Server-side sessions. The signed cookie only carries a random session id plus user and
 * business; the row decides whether it is still valid, so logout and password changes take
 * effect immediately instead of when the cookie expires.
 */
export async function createSession(db: Db, actor: ActorContext, ttlSeconds: number) {
  const id = randomBytes(16).toString('base64url');
  const now = new Date();
  await db.session.create({
    data: {
      id,
      userId: actor.userId,
      businessId: actor.businessId,
      createdAt: now,
      expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
    },
  });
  // Housekeeping: drop this user's long-expired sessions (no business history is involved).
  await db.session.deleteMany({
    where: { userId: actor.userId, expiresAt: { lt: new Date(now.getTime() - 7 * 86_400_000) } },
  });
  return id;
}

/** Ends one session (logout). Unknown or already revoked ids are ignored. */
export async function revokeSession(db: Db, sessionId: string) {
  await db.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/** Ends every session of a user, optionally keeping the current one (password changes). */
export async function revokeUserSessions(db: Db, userId: string, keepSessionId?: string) {
  const { count } = await db.session.updateMany({
    where: { userId, revokedAt: null, ...(keepSessionId && { id: { not: keepSessionId } }) },
    data: { revokedAt: new Date() },
  });
  return count;
}
