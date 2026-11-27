/* eslint-disable no-console -- CLI script: printing a summary is its job. */
// Creates a real business and its owner on a fresh deployment:
//   BUSINESS_NAME="Annapurna Grain Traders" OWNER_NAME="Suresh" OWNER_PHONE=9876543210 \
//   OWNER_PASSWORD='a long passphrase' pnpm --filter @boltabiz/api create-owner
// The password is read from the environment (not an argument) so it stays out of shell history
// and process listings. Applies migrations first. Idempotent per phone + business name.
import { passwordSchema } from '@boltabiz/shared';
import { loadRootEnvFile } from '../src/config/loadEnvFile.js';
import { createPrismaClient } from '../src/lib/prisma.js';
import { runPrismaCli } from '../src/lib/prismaCli.js';
import { createBusiness } from '../src/seed/business.js';

loadRootEnvFile();
const url = process.env.DATABASE_URL;
const required = ['BUSINESS_NAME', 'OWNER_NAME', 'OWNER_PHONE', 'OWNER_PASSWORD'] as const;
const missing = required.filter((k) => !process.env[k]?.trim());
if (!url || missing.length > 0) {
  console.error(`Set ${[...(url ? [] : ['DATABASE_URL']), ...missing].join(', ')}.`);
  process.exit(1);
}
const phone = process.env.OWNER_PHONE!.trim();
if (!/^[0-9]{10}$/.test(phone)) {
  console.error('OWNER_PHONE must be a 10-digit phone number.');
  process.exit(1);
}
const password = passwordSchema.safeParse(process.env.OWNER_PASSWORD);
if (!password.success) {
  console.error(`OWNER_PASSWORD: ${password.error.issues[0]?.message}`);
  process.exit(1);
}

runPrismaCli(['migrate', 'deploy'], { databaseUrl: url });
const db = createPrismaClient(url);
try {
  const name = process.env.BUSINESS_NAME!.trim();
  const already = await db.membership.findFirst({
    where: { role: 'OWNER', user: { phone }, business: { name } },
  });
  if (already) {
    console.log(`"${name}" already exists with owner ${phone}. Nothing to do.`);
  } else {
    await createBusiness(db, {
      businessName: name,
      ownerName: process.env.OWNER_NAME!.trim(),
      ownerPhone: phone,
      ownerPassword: password.data,
      ...(process.env.GODOWN_NAME?.trim() && { godownName: process.env.GODOWN_NAME.trim() }),
    });
    console.log(`Created "${name}". Log in with phone ${phone} and the password you set.`);
    console.log('Next: add products, parties and staff from Setup.');
  }
} finally {
  await db.$disconnect();
}
