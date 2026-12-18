import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny } from 'zod';
import { ApiError } from '../utils/errors.js';

function toDetail(error: { issues: Array<{ message: string; path: Array<string | number> }> }) {
  return error.issues.map((issue) => ({
    msg: issue.message,
    loc: issue.path.map(String),
  }));
}

export function validateBody(schema: ZodTypeAny) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) return next(new ApiError(422, toDetail(parsed.error)));
    req.body = parsed.data;
    next();
  };
}

export function validateQuery(schema: ZodTypeAny) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.query ?? {});
    if (!parsed.success) return next(new ApiError(422, toDetail(parsed.error)));
    (req as Request & { validatedQuery?: unknown }).validatedQuery = parsed.data;
    next();
  };
}
