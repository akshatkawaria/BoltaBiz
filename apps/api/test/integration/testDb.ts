import { loadRootEnvFile } from '../../src/config/loadEnvFile.js';
import { createPrismaClient, type Db } from '../../src/lib/prisma.js';

/** The dedicated test database URL. Refuses to run against the development database. */
export function testDatabaseUrl(): string {
  loadRootEnvFile();
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error('TEST_DATABASE_URL is not set. Copy it from .env.example into .env.');
  }
  if (url === process.env.DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL must differ from DATABASE_URL: integration tests wipe it.');
  }
  return url;
}

export function createTestDb(): Db {
  return createPrismaClient(testDatabaseUrl());
}
