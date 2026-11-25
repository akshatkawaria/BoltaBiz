import { defineConfig } from 'prisma/config';
import { loadRootEnvFile } from './src/config/loadEnvFile.js';

// The same root .env loader as the API runtime, so Prisma CLI and app use one configuration.
loadRootEnvFile();

const url = process.env.DATABASE_URL;
if (!url) {
  // eslint-disable-next-line no-console -- tell the developer why database commands will fail
  console.warn(
    '[boltabiz] DATABASE_URL is not set. Copy .env.example to .env in the repository root. ' +
      '`prisma generate` still works; database commands will fail.',
  );
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx --conditions=source prisma/seed.ts',
  },
  datasource: {
    // `prisma generate` needs no database. The fallback names the problem if a command tries
    // to connect with it ("credentials for `DATABASE_URL_not_set`").
    url: url ?? 'postgresql://DATABASE_URL_not_set@127.0.0.1:5432/DATABASE_URL_not_set',
  },
});
