import { HttpException, HttpStatus } from '@nestjs/common';

/** Application error rendered as `{ "error": { "code", "message", ...details } }` (docs/API.md). */
export class ApiError extends HttpException {
  constructor(
    status: HttpStatus,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super({ error: { code, message, ...details } }, status);
  }
}

export const Errors = {
  validation: (message: string, details?: Record<string, unknown>) =>
    new ApiError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', message, details),
  unauthorized: (code = 'UNAUTHORIZED', message = 'Authentication required') =>
    new ApiError(HttpStatus.UNAUTHORIZED, code, message),
  forbidden: (code: string, message: string) => new ApiError(HttpStatus.FORBIDDEN, code, message),
  conflict: (code: string, message: string) => new ApiError(HttpStatus.CONFLICT, code, message),
  tooManyRequests: (message: string, retryAfterSeconds?: number) =>
    new ApiError(
      HttpStatus.TOO_MANY_REQUESTS,
      'RATE_LIMITED',
      message,
      retryAfterSeconds === undefined ? undefined : { retryAfterSeconds },
    ),
  locked: (code: string, message: string) => new ApiError(HttpStatus.LOCKED, code, message),
};
