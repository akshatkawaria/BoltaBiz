import type { Role } from '../generated/prisma/client.js';

/**
 * Who is acting, and for which business. Built by the auth/tenant middleware from the
 * verified session, never from request bodies or AI output. Every service call that
 * reads or writes business data takes one of these.
 */
export type ActorContext = {
  readonly businessId: string;
  readonly userId: string;
  readonly role: Role;
};
