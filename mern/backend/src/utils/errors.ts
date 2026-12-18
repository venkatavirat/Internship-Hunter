export class ApiError extends Error {
  status: number;
  detail: unknown;
  headers?: Record<string, string>;

  constructor(status: number, detail: unknown, headers?: Record<string, string>) {
    super(typeof detail === 'string' ? detail : JSON.stringify(detail));
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.headers = headers;
  }
}

export function unauthorized(message = 'Authentication required'): ApiError {
  return new ApiError(401, message);
}

export function forbidden(message = 'Forbidden'): ApiError {
  return new ApiError(403, message);
}

export function notFound(message = 'Not found'): ApiError {
  return new ApiError(404, message);
}
