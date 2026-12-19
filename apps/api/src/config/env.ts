import { z } from 'zod';
import { APP_ENVS, isPlaceholderSecret, type AppEnv } from './appEnv.js';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** development | demo | production. Defaults to production when NODE_ENV=production. */
  APP_ENV: z.enum(APP_ENVS).optional(),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z
    .string()
    .url()
    .refine((value) => /^postgres(ql)?:\/\//.test(value), 'must be a postgresql:// URL'),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
  /** Passwordless login for the seeded demo accounts. On in development/demo; never in production. */
  DEMO_LOGIN_ENABLED: z.stringbool().optional(),
  /** Load demo data into an empty database at start (Docker demo). Never in production. */
  SEED_DEMO_DATA: z.stringbool().default(false),
  /** Secure (HTTPS-only) session cookies. Defaults to on in production; off only for local HTTP. */
  COOKIE_SECURE: z.stringbool().optional(),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(12),
  /** Number of reverse proxies in front of the app (hosting platforms): 1 on Render/Railway. */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  /** Server-side only. Without it the app runs, but voice commands return AI_UNAVAILABLE. */
  GEMINI_API_KEY: z.string().min(20, 'looks too short').optional(),
  GEMINI_MODEL: z
    .string()
    .regex(/^[a-z0-9.-]+$/)
    .default('gemini-3.5-flash'),
  /** Tried in order when the primary model times out, is overloaded or out of quota. */
  GEMINI_FALLBACK_MODELS: z
    .string()
    .regex(/^[a-z0-9.,-]+$/)
    .default('gemini-3.5-flash-lite')
    .transform((v) => v.split(',').filter(Boolean)),
  /** Per attempt, and for the whole extraction including retries and fallbacks. */
  GEMINI_TIMEOUT_MS: z.coerce.number().int().min(2000).max(120_000).default(20_000),
  GEMINI_TOTAL_TIMEOUT_MS: z.coerce.number().int().min(5000).max(180_000).default(45_000),
  VOICE_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(600).default(20),
  /** Background scheduler for internal udhaar reminders (dashboard views also refresh them). */
  REMINDER_SCHEDULER_ENABLED: z.stringbool().default(true),
  /** The live conversational assistant (Gemini Live, spoken replies). Off unless enabled. */
  GEMINI_LIVE_ENABLED: z.stringbool().default(false),
  /** A Gemini Live (bidiGenerateContent) model ID; required when the assistant is enabled. */
  GEMINI_LIVE_MODEL: z
    .string()
    .regex(/^[a-z0-9.-]+$/)
    .optional(),
  /** Optional prebuilt voice name for spoken replies; the model's default when unset. */
  GEMINI_LIVE_VOICE: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,40}$/)
    .optional(),
  /** Live sessions a user may open per minute (each mints a short-lived token). */
  ASSISTANT_SESSIONS_PER_MINUTE: z.coerce.number().int().min(1).max(60).default(6),
});

export type Env = Readonly<
  z.infer<typeof envSchema> & {
    /** Resolved deployment kind (APP_ENV, or production when NODE_ENV=production). */
    appEnv: AppEnv;
    /** Effective setting: passwordless demo login allowed. */
    demoLoginEnabled: boolean;
    /** Effective setting: session cookies marked Secure (HTTPS only). */
    secureCookies: boolean;
  }
>;

/** The placeholder in .env.example: means "no key", never sent to Gemini. */
export const GEMINI_KEY_PLACEHOLDER = 'your_key_here';

export class EnvValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'EnvValidationError';
  }
}

/** Validates a raw environment object. Pure, so it can be unit-tested. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  // Treat empty strings (e.g. `GEMINI_API_KEY=`) and the .env.example key placeholder as unset.
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(
      ([key, value]) =>
        value !== undefined &&
        value !== '' &&
        !(key === 'GEMINI_API_KEY' && value === GEMINI_KEY_PLACEHOLDER),
    ),
  );
  // Hosting platforms (Render, Railway, Fly, Cloud Run) assign the port as PORT.
  if (cleaned.API_PORT === undefined && cleaned.PORT !== undefined) cleaned.API_PORT = cleaned.PORT;
  const result = envSchema
    .superRefine((v, ctx) => {
      const appEnv = v.APP_ENV ?? (v.NODE_ENV === 'production' ? 'production' : 'development');
      // Production fails closed: unsafe demo settings stop the server instead of being ignored.
      if (appEnv === 'production') {
        if (v.DEMO_LOGIN_ENABLED === true)
          ctx.addIssue({
            code: 'custom',
            path: ['DEMO_LOGIN_ENABLED'],
            message: 'passwordless demo login is not allowed when APP_ENV=production',
          });
        if (v.SEED_DEMO_DATA)
          ctx.addIssue({
            code: 'custom',
            path: ['SEED_DEMO_DATA'],
            message: 'demo data must never be loaded when APP_ENV=production',
          });
        if (v.COOKIE_SECURE === false)
          ctx.addIssue({
            code: 'custom',
            path: ['COOKIE_SECURE'],
            message: 'session cookies must be Secure (HTTPS) when APP_ENV=production',
          });
        if (isPlaceholderSecret(v.JWT_SECRET))
          ctx.addIssue({
            code: 'custom',
            path: ['JWT_SECRET'],
            message: 'is the .env.example placeholder; set a long random secret for production',
          });
      }
      if (!v.GEMINI_LIVE_ENABLED) return;
      if (!v.GEMINI_LIVE_MODEL)
        ctx.addIssue({
          code: 'custom',
          path: ['GEMINI_LIVE_MODEL'],
          message: 'required when GEMINI_LIVE_ENABLED=true',
        });
      if (!v.GEMINI_API_KEY)
        ctx.addIssue({
          code: 'custom',
          path: ['GEMINI_API_KEY'],
          message: 'required when GEMINI_LIVE_ENABLED=true',
        });
    })
    .safeParse(cleaned);
  if (!result.success) {
    // Report variable names and reasons only, never values (they may be secrets).
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new EnvValidationError(issues);
  }
  const v = result.data;
  const appEnv: AppEnv = v.APP_ENV ?? (v.NODE_ENV === 'production' ? 'production' : 'development');
  return Object.freeze({
    ...v,
    appEnv,
    demoLoginEnabled: appEnv === 'production' ? false : (v.DEMO_LOGIN_ENABLED ?? true),
    secureCookies: appEnv === 'production' ? true : (v.COOKIE_SECURE ?? false),
  });
}
