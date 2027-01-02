import type { ServerResponse } from 'node:http';
import { pipeline, type Readable, type Writable } from 'node:stream';

/**
 * Sends a download. A client that leaves closes the source too; a source that fails cuts the answer, so nothing is
 * appended to a half-sent file. A GridFS stream closes its cursor only on `abort()`, not on `destroy()`.
 * HEAD sends headers only: the source is closed unread.
 */
export function sendDownload(source: Readable & { abort?: () => Promise<void> }, response: Writable): void {
  const close = () => {
    // eslint-disable-next-line mish/no-dropped-rejection -- only closes the cursor of an answer already over
    source.abort?.().catch(() => undefined);
  };
  // Gone before the answer starts: `pipeline` would throw.
  if (response.destroyed) {
    source.destroy();
    return close();
  }
  if ((response as Partial<ServerResponse>).req?.method === 'HEAD') {
    response.end();
    source.destroy();
    return close();
  }
  pipeline(source, response, (error) => {
    if (error) close();
  });
}
