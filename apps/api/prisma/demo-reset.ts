/* eslint-disable no-console -- CLI script: printing a summary is its job. */
// Resets the DEMO database to a clean, known state:
//   pnpm demo:reset --yes
// Uses DEMO_DATABASE_URL if set, otherwise DATABASE_URL. Applies migrations, refuses to touch a
// database that holds any non-demo business, seeds the demo business, then verifies that
// dashboard figures equal the stored records.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { loadRootEnvFile } from '../src/config/loadEnvFile.js';
import { resetAllData } from '../src/lib/dbReset.js';
import { createPrismaClient } from '../src/lib/prisma.js';
import { DEMO, seedDemo } from '../src/seed/demoData.js';
import { assertOnlyDemoData, verifyDemoFigures } from '../src/seed/demoSafety.js';

loadRootEnvFile();
const url = process.env.DEMO_DATABASE_URL || process.env.DATABASE_URL;
if (!url) throw new Error('Set DATABASE_URL (or DEMO_DATABASE_URL) in .env');
const target = new URL(url);
const where = `${target.hostname}:${target.port || 5432}${target.pathname}`;

if (!process.argv.includes('--yes')) {
  console.log(`This will ERASE and re-create the demo data in ${where}.`);
  console.log('It refuses to run if that database contains any other business.');
  console.log('Run again with --yes to continue:  pnpm demo:reset --yes');
  process.exit(1);
}

console.log(`Applying migrations to ${where}…`);
execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
  cwd: resolve(import.meta.dirname, '..'),
  env: { ...process.env, DATABASE_URL: url },
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

const db = createPrismaClient(url);
try {
  await assertOnlyDemoData(db);
  await resetAllData(db);
  const { businessId } = await seedDemo(db);
  const problems = await verifyDemoFigures(db, businessId);
  if (problems.length > 0) {
    console.error('Demo data failed verification:\n - ' + problems.join('\n - '));
    process.exit(1);
  }
  console.log(`\nDemo ready: "${DEMO.business.name}" in ${where}`);
  console.log('Verified: stock and party balances match history; dashboard matches the database.');
  console.log(
    `Log in as owner ${DEMO.owner.phone} (${DEMO.owner.name}) or staff ${DEMO.staff.phone} (${DEMO.staff.name}).`,
  );
} finally {
  await db.$disconnect();
}
