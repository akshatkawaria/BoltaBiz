import { Prisma } from '../generated/prisma/client.js';

/** True for a unique-constraint violation, optionally on a constraint mentioning `field`. */
export function isUniqueViolation(error: unknown, field?: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return false;
  }
  return field === undefined || JSON.stringify(error.meta ?? {}).includes(field);
}
