import { pipeline, type Readable, type Writable } from 'node:stream';

/**
 * Sends a download. A client that leaves closes the source too; a source that fails cuts the answer, so nothing is
 * appended to a half-sent file. A GridFS stream closes its cursor only on `abort()`, not on `destroy()`.
 */
export function sendDownload(source: Readable & { abort?: () => Promise<void> }, response: Writable): void {
  const close = () => void source.abort?.().catch(() => undefined);
  // Gone before the answer starts: `pipeline` would throw.
  if (response.destroyed) {
    source.destroy();
    return close();
  }
  pipeline(source, response, (error) => {
    if (error) close();
  });
}
