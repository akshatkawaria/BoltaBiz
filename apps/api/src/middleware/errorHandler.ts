import type { ApiError } from '@boltabiz/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { Prisma } from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError('NOT_FOUND', `Route not found: ${req.method} ${req.path}`));
};

function isBodyParserError(err: unknown): err is { status: number; type: string } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    'status' in err &&
    typeof (err as { status: unknown }).status === 'number'
  );
}

/**
 * Safety net for database errors that services did not translate. Messages are generic;
 * constraint names and SQL never reach the client.
 */
function mapDatabaseError(err: unknown): AppError | null {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2025') return new AppError('NOT_FOUND', 'Record not found');
    if (err.code === 'P2002')
      return new AppError('CONFLICT', 'A record with these details already exists');
    if (err.code === 'P2003')
      return new AppError('CONFLICT', 'This record is in use and cannot be changed');
  }
  if (err instanceof Error && err.message.includes('BOLTABIZ_IMMUTABLE')) {
    return new AppError(
      'CONFLICT',
      'Posted records cannot be changed; void the transaction instead',
    );
  }
  return null;
}

/** Converts every error into the `{ error }` envelope. Never leaks stack traces. */
export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  let appError: AppError;
  if (err instanceof AppError) {
    appError = err;
  } else if (isBodyParserError(err) && err.status >= 400 && err.status < 500) {
    // Malformed JSON, payload too large, etc.
    appError = new AppError('VALIDATION_ERROR', 'Invalid request body', undefined, err.status);
  } else if (mapDatabaseError(err)) {
    appError = mapDatabaseError(err)!;
  } else {
    req.log.error({ err }, 'Unhandled error');
    appError = new AppError('INTERNAL_ERROR', 'Something went wrong');
  }

  if (appError.status >= 500 && err instanceof AppError) {
    req.log.error({ err }, appError.message);
  }

  const body: ApiError = {
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details !== undefined && { details: appError.details }),
      ...(typeof req.id === 'string' && { requestId: req.id }),
    },
  };
  res.status(appError.status).json(body);
};
