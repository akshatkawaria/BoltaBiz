import type { Db } from './prisma.js';

/** Every application table, in no particular order (TRUNCATE … CASCADE handles FKs). */
const TABLES = [
  'sessions',
  'reminder_runs',
  'reminders',
  'follow_ups',
  'payment_allocations',
  'due_date_changes',
  'stock_audit_lines',
  'stock_audits',
  'ledger_entries',
  'stock_movements',
  'stock_balances',
  'transaction_lines',
  'transactions',
  'item_units',
  'items',
  'units',
  'godowns',
  'parties',
  'memberships',
  'users',
  'businesses',
] as const;

/**
 * Wipes all application data. For local seeding and tests ONLY.
 * TRUNCATE does not fire the row-level append-only triggers, which is intended here:
 * this is a full reset, never a correction of business history.
 */
export async function resetAllData(db: Db): Promise<void> {
  if (process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production') {
    throw new Error('Refusing to reset the database in production (NODE_ENV or APP_ENV)');
  }
  const list = TABLES.map((t) => `"${t}"`).join(', ');
  await db.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}
