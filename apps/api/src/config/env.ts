import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z
    .string()
    .url()
    .refine((value) => /^postgres(ql)?:\/\//.test(value), 'must be a postgresql:// URL'),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
  /** Seeded-user login without password. Defaults to on outside production. */
  DEMO_LOGIN_ENABLED: z.stringbool().optional(),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(12),
  /** Server-side only. Without it the app runs, but voice commands return AI_UNAVAILABLE. */
  GEMINI_API_KEY: z.string().min(20, 'looks too short').optional(),
  GEMINI_MODEL: z
    .string()
    .regex(/^[a-z0-9.-]+$/)
    .default('gemini-3.5-flash'),
  GEMINI_TIMEOUT_MS: z.coerce.number().int().min(2000).max(120_000).default(30_000),
  VOICE_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(600).default(20),
});

export type Env = Readonly<z.infer<typeof envSchema>>;

export class EnvValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'EnvValidationError';
  }
}

/** Validates a raw environment object. Pure, so it can be unit-tested. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  // Treat empty strings (e.g. `GEMINI_API_KEY=`) as unset.
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value !== ''),
  );
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    // Report variable names and reasons only, never values (they may be secrets).
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new EnvValidationError(issues);
  }
  return Object.freeze(result.data);
}
