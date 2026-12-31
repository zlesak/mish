import type { IncomingMessage, Server, ServerResponse } from 'node:http';

/**
 * The server's own `requestTimeout`: above the longest an upload may be set to (5 h, the options of the models and the
 * import), so an upload ends with its own answer. Every other request is ended by `limitRequests`.
 */
export const SERVER_REQUEST_TIMEOUT_MS = 5 * 3600_000 + 60_000;
/** The least time the rest of a body gets once its file has been answered. */
const REST_MS = 30_000;

/** Lifts the limit of one request; calling what it returns puts the limit back. */
const suspensions = new WeakMap<IncomingMessage, () => () => void>();

/**
 * Node has one `requestTimeout` for all routes. This keeps the value `server` was created with for every request and
 * raises the server's own one, so only a request that asks ({@link suspendRequestLimit}) may take longer. A body still
 * incomplete at the limit ends as Node would end it: 408 when nothing was answered, and the connection closed. The
 * time counts from the end of the headers, which `headersTimeout` bounds as before.
 */
export function limitRequests(server: Server) {
  const limitMs = server.requestTimeout;
  server.requestTimeout = SERVER_REQUEST_TIMEOUT_MS;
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
