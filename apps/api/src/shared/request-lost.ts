import type { IncomingMessage } from 'node:http';
import { finished } from 'node:stream';

/**
 * Calls `lost` once when the body of `request` can no longer be read to its end: the connection closed first, before or
 * after this call. `request.complete` does not tell this (#696): it is true as soon as the whole body has arrived, which
 * can be long before it is read (backpressure), and a request closed in between never emits 'end', so a parser it is
 * piped into waits forever.
 */
export function onRequestLost(request: IncomingMessage, lost: () => void): void {
  finished(request, (error) => {
    if (error) lost();
  });
}
