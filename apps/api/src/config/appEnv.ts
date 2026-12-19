/**
 * Which kind of deployment this is. It decides the security defaults, so it is resolved the same
 * way by the server, the seed scripts and the tests.
 *
 * - `production`: a real business deployment. Fails closed: no passwordless demo login, no demo
 *   data, secure cookies only, no placeholder secrets.
 * - `demo`: the local Docker demonstration (`docker compose up`). Demo accounts and data allowed.
 * - `development`: a developer's machine (`pnpm dev`) and tests.
 *
 * When APP_ENV is not set, a NODE_ENV=production build counts as production, so forgetting the
 * variable can never turn demo features on in a real deployment.
 */
export const APP_ENVS = ['development', 'demo', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

export function resolveAppEnv(source: Record<string, string | undefined>): AppEnv {
  const explicit = source.APP_ENV?.trim();
  if (explicit) {
    if (!(APP_ENVS as readonly string[]).includes(explicit))
      throw new Error(`APP_ENV must be one of ${APP_ENVS.join(', ')}`);
    return explicit as AppEnv;
  }
  return source.NODE_ENV === 'production' ? 'production' : 'development';
}

/** The public placeholder in .env.example; never acceptable as a real signing secret. */
export const isPlaceholderSecret = (secret: string) => /^change-me/i.test(secret.trim());
