// Chapter images are fetched with the token (an <img> cannot send it), so a chapter with many pictures means many
// requests the browser's own per-host limit would only queue anyway. This keeps at most MAX_PARALLEL running, in the
// order they were asked for, and lets a request that is no longer wanted (scrolled past, unmounted) leave the queue.
import { getGetChapterImageUrl } from '@mish/api-client/chapters';
import { authFetch } from '@mish/auth';

/** Images in flight at once (PLAN V11-6 risks: many pictures, no HTTP cache for `blob:` URLs). */
export const MAX_PARALLEL = 4;

let running = 0;
const waiting: (() => void)[] = [];

function release() {
  running -= 1;
  waiting.shift()?.();
}

/** Resolves when a slot is free; rejects (and leaves the queue) when `signal` aborts first. */
function slot(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const start = () => {
      signal.removeEventListener('abort', onAbort);
      running += 1;
      resolve();
    };
    const onAbort = () => {
      const at = waiting.indexOf(start);
      if (at >= 0) waiting.splice(at, 1);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (running < MAX_PARALLEL) start();
    else waiting.push(start);
  });
}

/**
 * The file of a stored image as a Blob. `authFetch`, not the generated `getChapterImage`: its fetcher reads a non-JSON
 * body as text, not as a Blob. The response is cacheable (`private, immutable`, ETag), so a second look is free.
 */
export async function loadImageBlob(imageId: string, signal: AbortSignal): Promise<Blob> {
  await slot(signal);
  try {
    const response = await authFetch(getGetChapterImageUrl(imageId), { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.blob();
  } finally {
    release();
  }
}

/** For tests: how many are running and waiting. */
export const queueState = () => ({ running, waiting: waiting.length });
