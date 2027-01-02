import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Routes that never read a request body skip the global body parsers.
 *
 * DELETE /api/users/account reads no body, but clients may send one. Behind the global JSON parser, a body that does not
 * arrive in full keeps the request in the parser until the connection drops (body-parser then answers 400 "request
 * aborted" and the route never runs, so the account is not deleted). ScribeAI hit exactly this (#369: 12 deletions
 * waited 180 s each). Skipping the parser lets the route answer as soon as the headers are in.
 * The API is mounted both under /<API_VERSION> and at the root, so the prefix is optional.
 */
const SKIP: { method: string; path: RegExp }[] = [
  { method: 'DELETE', path: /^(\/v\d+)?\/api\/users\/account\/?$/ },
];

export function skipsBodyParsing(req: Pick<Request, 'method' | 'originalUrl' | 'url'>): boolean {
  const path = String(req.originalUrl || req.url || '').split('?')[0] ?? '';
  return SKIP.some((s) => s.method === req.method && s.path.test(path));
}

/** Wraps a body parser so the bodiless routes pass straight through with an empty body. */
export function unlessBodiless(parser: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (skipsBodyParsing(req)) {
      req.body = req.body ?? {};
      next();
      return;
    }
    parser(req, res, next);
  };
}
