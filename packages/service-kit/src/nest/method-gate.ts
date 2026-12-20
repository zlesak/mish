import type { NextFunction, Request, Response } from 'express';
import { bearerToken, type TokenVerifier } from '../auth/token-verifier';
import { currentContext } from '../logging/context';
import type { Logger } from '../logging/logger';
import { statusProblem, toProblem } from '../result/problem';

/**
 * The parts of an Express router layer the gate reads (router 2.x): `matchers`, the functions the layer compiled from
 * its route path when the route was registered (path-to-regexp, with the router's case and strict options), and
 * `route.methods`. A matcher takes a path and returns a match object or false; no expression is built from the request.
 */
interface RouteLayer {
  readonly matchers?: readonly ((path: string) => unknown)[];
  readonly route?: { readonly methods: Readonly<Record<string, boolean | undefined>> };
}

/** Whether one of the layer's compiled matchers accepts `path` (what `Layer.prototype.match` does for a route layer). */
function routes(layer: RouteLayer, path: string): boolean {
  try {
    return (layer.matchers ?? []).some((matches) => matches(path) !== false);
  } catch {
    // A parameter that does not decode (bad percent-encoding): the router answers that request itself.
    return false;
  }
}

interface RouterHost {
  router?: { stack?: readonly RouteLayer[] };
}

/**
 * The methods the registered routes take on `path`, in the order of the Allow header, or undefined when no route has
 * that path (an unknown path: the router's 404). Read from the Express router itself, so it is exactly what the app
 * routes (global prefix, case-sensitive and strict routing included) and never a hand-kept list. HEAD is listed with
 * GET because Express serves it from the GET route (RFC 9110 §9.3.2).
 */
export function allowedMethods(app: RouterHost, path: string): readonly string[] | undefined {
  const methods = new Set<string>();
  // Relies on router 2.x internals (`layer.matchers`, `route.methods`; Express 5). After a router upgrade the Allow
  // sweep in apps/api/tests/check-order.test.ts (every contract path) must stay green; adapt this loop if it does not.
  for (const layer of app.router?.stack ?? []) {
    if (layer.route === undefined || !routes(layer, path)) continue;
    for (const [method, on] of Object.entries(layer.route.methods)) {
      if (on === true && method !== '_all') methods.add(method.toUpperCase());
    }
  }
  if (methods.size === 0) return undefined;
  if (methods.has('GET')) methods.add('HEAD');
  return [...methods].sort();
}

/**
 * checkOrder `method` (#368): a known path called with a method the contract does not have answers 405 with `Allow`;
 * an unknown path falls through to the router's 404. It runs before the body parsers (a 405 never reads the body) and
 * after authentication: a caller without a valid token learns no more than 401, on every path, the open ones (probes,
 * public operations) included. A token that cannot be checked because the realm keys are down is 503, as in the guard.
 */
export function methodGate(app: RouterHost, verifier: TokenVerifier, logger: Logger) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const allowed = allowedMethods(app, req.path);
    if (allowed === undefined || allowed.includes(req.method)) return next();
    const traceId = currentContext()?.traceId;
    const verified = await verifier.verify(bearerToken(req.headers.authorization));
    if (!verified.ok) {
      if (verified.error.rejection === 'keys-unavailable') {
        logger.error({ 'event.reason': 'keys-unavailable' }, 'token not checked: realm keys unavailable');
        res
          .status(503)
          .setHeader('Retry-After', '30')
          .type('application/problem+json')
          .json(toProblem({ code: 'SERVICE_UNAVAILABLE', retryAfterSeconds: 30 }, traceId));
        return;
      }
      logger.warn({ 'event.reason': verified.error.rejection }, 'authentication failed');
      res
        .status(401)
        .type('application/problem+json')
        .json(toProblem({ code: 'UNAUTHENTICATED' }, traceId));
      return;
    }
    const ctx = currentContext();
    if (ctx !== undefined) ctx.userId = verified.value.sub;
    res.status(405).setHeader('Allow', allowed.join(', '));
    res.type('application/problem+json').json(statusProblem(405, traceId));
  };
}
