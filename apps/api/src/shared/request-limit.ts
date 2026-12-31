import type { IncomingMessage, Server, ServerResponse } from 'node:http';

/** The longest an upload may be set to (the options of the models and the import), seconds. */
export const MAX_UPLOAD_DURATION_S = 5 * 3600;
/**
 * The server's own `requestTimeout`: above the longest upload, so an upload ends with its own answer. Every other
 * request is ended by `limitRequests`.
 */
export const SERVER_REQUEST_TIMEOUT_MS = MAX_UPLOAD_DURATION_S * 1000 + 60_000;
/** The least time the rest of a body gets once its file has been answered. */
const REST_MS = 30_000;

/** Lifts the limit of one request; calling what it returns puts the limit back. */
const suspensions = new WeakMap<IncomingMessage, () => () => void>();

/**
 * Node has one `requestTimeout` for all routes. This keeps the value `server` was created with for every request and
 * raises the server's own one, so only a request that asks ({@link suspendRequestLimit}) may take longer. A body still
 * incomplete at the limit ends as Node would end it: 408 when nothing was answered, and the connection closed. The
 * time counts from the end of the headers, which `headersTimeout` bounds as before.
 *
 * Every request gets the limit: one with an `Expect` the server does not know never reaches the middleware, so it is
 * refused here and its connection closed.
 */
export function limitRequests(server: Server) {
  const limitMs = server.requestTimeout;
  server.requestTimeout = SERVER_REQUEST_TIMEOUT_MS;
  server.on('checkExpectation', (_request: IncomingMessage, response: ServerResponse) => {
    response.writeHead(417, { Connection: 'close', 'Content-Length': 0 }).end();
  });
  return (request: IncomingMessage, response: ServerResponse, next: () => void): void => {
    if (limitMs === 0) return next();
    const end = () => {
      if (request.complete || request.socket.destroyed) return;
      // No socket: the response waits behind an earlier one of this connection.
      if (response.socket && !response.headersSent)
        response.socket.write('HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n');
      request.socket.destroy();
    };
    const deadline = performance.now() + limitMs;
    let timer = setTimeout(end, limitMs).unref();
    request.once('close', () => clearTimeout(timer));
    suspensions.set(request, () => {
      clearTimeout(timer);
      return () => {
        // Nothing left to limit, and after 'close' nothing would clear the timer.
        if (request.complete || request.socket.destroyed) return;
        const left = Math.max(deadline - performance.now(), Math.min(limitMs, REST_MS));
        timer = setTimeout(end, left).unref();
      };
    });
    next();
  };
}

/**
 * For a request whose reader has a deadline of its own: the general limit no longer ends it. Call what this returns
 * once it is answered.
 */
export const suspendRequestLimit = (request: IncomingMessage): (() => void) =>
  suspensions.get(request)?.() ?? (() => undefined);
