import type { ApiError } from '@boltabiz/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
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
