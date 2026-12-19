/* eslint-disable no-console -- CLI script: printing a summary is its job. */
// Loads the demo business ONLY into an empty database. Never deletes or changes anything, so it
// is safe to run on every container start (`docker compose up`): the first start seeds, later
// starts find data and skip. For a full reset of a demo database use `pnpm demo:reset` instead.
import { resolveAppEnv } from '../src/config/appEnv.js';
import { loadRootEnvFile } from '../src/config/loadEnvFile.js';
import { createPrismaClient } from '../src/lib/prisma.js';
import { findBalanceMismatches } from '../src/modules/posting/consistency.js';
import { DEMO, seedDemo } from '../src/seed/demoData.js';

loadRootEnvFile();
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
// Fail closed: demo accounts (passwordless) must never be created in a real deployment.
if (resolveAppEnv(process.env) === 'production') {
  console.error(
    '[seed] Refusing to load demo data: APP_ENV is production (or NODE_ENV=production without ' +
      'APP_ENV). Demo data is only for APP_ENV=demo or development.',
  );
  process.exit(1);
}

const db = createPrismaClient(url);
try {
  const [businesses, users] = await Promise.all([
    db.business.count(),
    db.user.count({ where: { phone: { in: [DEMO.owner.phone, DEMO.staff.phone] } } }),
  ]);
  if (businesses > 0 || users > 0) {
    console.log(`[seed] Database already has data (${businesses} business(es)); not seeding.`);
  } else {
    const { businessId } = await seedDemo(db);
    const mismatches = await findBalanceMismatches(db, businessId);
    if (mismatches.stock.length || mismatches.parties.length)
      throw new Error(`Seed produced inconsistent balances: ${JSON.stringify(mismatches)}`);
    console.log(
      `[seed] Demo business "${DEMO.business.name}" created. Log in as owner ${DEMO.owner.phone} or staff ${DEMO.staff.phone}.`,
    );
  }
} finally {
  await db.$disconnect();
}
