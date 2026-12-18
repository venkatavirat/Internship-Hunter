import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../utils/errors.js';

export function errorHandler(error: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (error instanceof ApiError) {
    if (error.headers) {
      for (const [key, value] of Object.entries(error.headers)) res.setHeader(key, value);
    }
    res.status(error.status).json({ detail: error.detail });
    return;
  }
  if (error instanceof Error && error.name === 'ValidationError') {
    res.status(422).json({ detail: error.message });
    return;
  }
  if (error instanceof Error && error.name === 'CastError') {
    res.status(404).json({ detail: 'Resource not found' });
    return;
  }
  if (error instanceof Error && (error as { code?: number }).code === 11000) {
    res.status(409).json({ detail: 'Resource already exists' });
    return;
  }
  // Never leak internals or secrets in response bodies.
  console.error('Unhandled API error:', error instanceof Error ? error.name : 'Unknown');
  res.status(500).json({ detail: 'Internal server error' });
}

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ detail: 'Not found' });
}
