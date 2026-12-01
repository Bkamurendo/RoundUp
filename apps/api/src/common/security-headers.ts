import type { NextFunction, Request, Response } from 'express';

/**
 * Security headers for a JSON API (OWASP ASVS 14.4). Responses carry personal and financial
 * data, so nothing is cached; the API is never framed or rendered as a page. Swagger UI (`/docs`,
 * non-production only) is exempt from the strict CSP because it needs its own scripts.
 */
export function securityHeaders(opts: { hsts: boolean }) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (!req.path.startsWith('/docs')) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      res.setHeader('Cache-Control', 'no-store');
    }
    if (opts.hsts)
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  };
}
