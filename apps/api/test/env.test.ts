import { describe, expect, it } from 'vitest';
import { EnvValidationError, parseEnv } from '../src/config/env.js';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_SECRET: 'x'.repeat(32),
};

describe('parseEnv', () => {
  it('applies defaults for optional values', () => {
    const env = parseEnv(valid);
    expect(env.NODE_ENV).toBe('development');
    expect(env.API_PORT).toBe(4000);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('uses the hosting platform PORT when API_PORT is not set', () => {
    expect(parseEnv({ ...valid, PORT: '10000' }).API_PORT).toBe(10000);
    expect(parseEnv({ ...valid, PORT: '10000', API_PORT: '5050' }).API_PORT).toBe(5050);
  });

  it('coerces API_PORT from a string', () => {
    expect(parseEnv({ ...valid, API_PORT: '5050' }).API_PORT).toBe(5050);
  });

  it('treats empty strings as unset', () => {
    const env = parseEnv({ ...valid, GEMINI_API_KEY: '', API_PORT: '' });
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.API_PORT).toBe(4000);
  });

  it('treats the .env.example key placeholder as "no key"', () => {
    expect(parseEnv({ ...valid, GEMINI_API_KEY: 'your_key_here' }).GEMINI_API_KEY).toBeUndefined();
  });

  it('starts without any AI key (only the database URL and JWT secret are required)', () => {
    const env = parseEnv(valid);
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.GEMINI_LIVE_ENABLED).toBe(false);
  });

  describe('demo / production separation (fails closed)', () => {
    const prod = { ...valid, APP_ENV: 'production' };
    const issues = (src: Record<string, string>) => {
      try {
        parseEnv(src);
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    };

    it('development and demo allow demo login by default; production never does', () => {
      expect(parseEnv(valid)).toMatchObject({ appEnv: 'development', demoLoginEnabled: true });
      expect(parseEnv({ ...valid, APP_ENV: 'demo' })).toMatchObject({
        appEnv: 'demo',
        demoLoginEnabled: true,
        secureCookies: false,
      });
      expect(parseEnv(prod)).toMatchObject({
        appEnv: 'production',
        demoLoginEnabled: false,
        secureCookies: true,
      });
    });

    it('a NODE_ENV=production build without APP_ENV is treated as production', () => {
      expect(parseEnv({ ...valid, NODE_ENV: 'production' }).appEnv).toBe('production');
      expect(issues({ ...valid, NODE_ENV: 'production', DEMO_LOGIN_ENABLED: 'true' })).toMatch(
        /DEMO_LOGIN_ENABLED/,
      );
    });

    it('refuses to start production with demo login, demo data, insecure cookies or a placeholder secret', () => {
      expect(issues({ ...prod, DEMO_LOGIN_ENABLED: 'true' })).toMatch(/DEMO_LOGIN_ENABLED/);
      expect(issues({ ...prod, SEED_DEMO_DATA: 'true' })).toMatch(/SEED_DEMO_DATA/);
      expect(issues({ ...prod, COOKIE_SECURE: 'false' })).toMatch(/COOKIE_SECURE/);
      const placeholder = issues({
        ...prod,
        JWT_SECRET: 'change-me-to-a-long-random-string-at-least-32-chars',
      });
      expect(placeholder).toMatch(/JWT_SECRET/);
      expect(placeholder).not.toContain('change-me-to-a-long');
    });

    it('accepts explicit safe production settings and rejects unknown APP_ENV values', () => {
      expect(() =>
        parseEnv({ ...prod, DEMO_LOGIN_ENABLED: 'false', SEED_DEMO_DATA: 'false' }),
      ).not.toThrow();
      expect(issues({ ...valid, APP_ENV: 'staging' })).toMatch(/APP_ENV/);
    });

    it('Gemini stays optional in production', () => {
      expect(parseEnv(prod).GEMINI_API_KEY).toBeUndefined();
    });
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => parseEnv({ JWT_SECRET: valid.JWT_SECRET })).toThrow(EnvValidationError);
  });

  it('rejects a non-Postgres DATABASE_URL', () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: 'mysql://u:p@localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('rejects a short JWT_SECRET without echoing its value', () => {
    try {
      parseEnv({ ...valid, JWT_SECRET: 'tooshort-secret' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as Error).message).toContain('JWT_SECRET');
      expect((error as Error).message).not.toContain('tooshort-secret');
    }
  });

  it('returns a frozen object', () => {
    expect(Object.isFrozen(parseEnv(valid))).toBe(true);
  });
});
