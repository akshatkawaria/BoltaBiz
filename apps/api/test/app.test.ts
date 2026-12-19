import { apiErrorSchema, apiSuccessSchema, healthSchema } from '@boltabiz/shared';
import express, { Router } from 'express';
import { pino } from 'pino';
import { pinoHttp } from 'pino-http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { AppError } from '../src/lib/errors.js';
import type { Db } from '../src/lib/prisma.js';
import { errorHandler, notFoundHandler } from '../src/middleware/errorHandler.js';
import { validate } from '../src/middleware/validate.js';

const logger = pino({ level: 'silent' });
// These tests never reach the database: health uses the injected checkDatabase.
const baseDeps = {
  logger,
  db: {} as Db,
  auth: {
    jwtSecret: 'x'.repeat(32),
    demoLoginEnabled: true,
    secureCookies: false,
    sessionTtlSeconds: 60,
    loginRatePerMinute: 20,
  },
};

describe('GET /api/v1/health', () => {
  it('returns 200 and status ok when the database is up', async () => {
    const app = createApp({ ...baseDeps, checkDatabase: async () => true });
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    const body = apiSuccessSchema(healthSchema).parse(res.body);
    expect(body.data).toMatchObject({ status: 'ok', database: 'up' });
  });

  it('returns 503 and status degraded when the database is down', async () => {
    const app = createApp({ ...baseDeps, checkDatabase: async () => false });
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(503);
    expect(res.body.data).toMatchObject({ status: 'degraded', database: 'down' });
  });

  it('sets security headers and hides the framework', async () => {
    const app = createApp({ ...baseDeps, checkDatabase: async () => true });
    const res = await request(app).get('/api/v1/health');

    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('echoes a valid x-request-id and generates one otherwise', async () => {
    const app = createApp({ ...baseDeps, checkDatabase: async () => true });

    const echoed = await request(app).get('/api/v1/health').set('x-request-id', 'abc12345-test');
    expect(echoed.headers['x-request-id']).toBe('abc12345-test');

    const generated = await request(app).get('/api/v1/health').set('x-request-id', 'bad id!');
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('error handling', () => {
  it('returns a NOT_FOUND envelope for unknown routes', async () => {
    const app = createApp({ ...baseDeps, checkDatabase: async () => true });
    const res = await request(app).get('/does-not-exist');

    expect(res.status).toBe(404);
    const body = apiErrorSchema.parse(res.body);
    expect(body.error.code).toBe('NOT_FOUND');
    expect(body.error.requestId).toBeTruthy();
  });

  it('asks for a login before revealing whether an API route exists (deny by default)', async () => {
    const app = createApp({ ...baseDeps, checkDatabase: async () => true });
    const res = await request(app).get('/api/v1/does-not-exist');

    expect(res.status).toBe(401);
    expect(apiErrorSchema.parse(res.body).error.code).toBe('UNAUTHENTICATED');
  });

  it('returns VALIDATION_ERROR for malformed JSON', async () => {
    const app = createApp({ ...baseDeps, checkDatabase: async () => true });
    const res = await request(app)
      .post('/api/v1/health')
      .set('content-type', 'application/json')
      .send('{"broken":');

    expect(res.status).toBe(400);
    expect(apiErrorSchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');
  });
});

describe('validate middleware and unexpected errors', () => {
  // A minimal app using the same middleware, so test-only routes stay out of production code.
  function appWithTestRoutes() {
    const app = express();
    app.use(pinoHttp({ logger }));
    app.use(express.json());
    const router = Router();
    router.post(
      '/echo',
      validate({ body: z.object({ qty: z.coerce.number().positive() }) }),
      (_req, res) => {
        res.json({ data: res.locals.validated.body });
      },
    );
    router.get('/boom', () => {
      throw new Error('database password is hunter2');
    });
    router.get('/conflict', () => {
      throw new AppError('CONFLICT', 'Already confirmed');
    });
    app.use('/t', router);
    app.use(notFoundHandler);
    app.use(errorHandler);
    return app;
  }

  it('passes parsed, coerced values to the handler', async () => {
    const res = await request(appWithTestRoutes()).post('/t/echo').send({ qty: '10' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ qty: 10 });
  });

  it('returns field-level issues on invalid input', async () => {
    const res = await request(appWithTestRoutes()).post('/t/echo').send({ qty: -1 });
    expect(res.status).toBe(400);
    const body = apiErrorSchema.parse(res.body);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details).toEqual([
      expect.objectContaining({ location: 'body', path: 'qty' }),
    ]);
  });

  it('maps AppError to its status code', async () => {
    const res = await request(appWithTestRoutes()).get('/t/conflict');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'CONFLICT', message: 'Already confirmed' });
  });

  it('hides internal error messages from clients', async () => {
    const res = await request(appWithTestRoutes()).get('/t/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });
});
