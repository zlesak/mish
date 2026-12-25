import type { AuthHeaders } from './types';

/** A download answered with an HTTP error (401, 403, 404, …). The UI shows one message; the status is for logs. */
export class DownloadError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
    statusText: string,
  ) {
    super(`Failed to download ${url}: ${status} ${statusText}`.trim());
    this.name = 'DownloadError';
  }
}

export const isAbortError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';

/** Errors other than an HTTP status that stopped a download (a lost network). */
const brokenDownloads = new WeakSet();

/** `error` is why a file did not arrive (for the failure report: a download, not a broken file). */
export const isDownloadFailure = (error: unknown): boolean =>
  error instanceof DownloadError || (typeof error === 'object' && error !== null && brokenDownloads.has(error));

/**
 * Downloads a file with `fetch`, the token in the `Authorization` header (R16: never in the URL, where nginx would log
 * it) and an `AbortSignal`, so leaving the page cancels the download. `onBytes(loaded, total)` reports progress;
 * `total` is `NaN` when the server sends no `Content-Length`.
 */
export async function download(
  url: string,
  headers: AuthHeaders,
  signal: AbortSignal | undefined,
  onBytes?: (loaded: number, total: number) => void,
): Promise<ArrayBuffer> {
  try {
    return await transfer(url, headers, signal, onBytes);
  } catch (error) {
    if (typeof error === 'object' && error !== null) brokenDownloads.add(error);
    throw error;
  }
}

async function transfer(
  url: string,
  headers: AuthHeaders,
  signal: AbortSignal | undefined,
  onBytes?: (loaded: number, total: number) => void,
): Promise<ArrayBuffer> {
  const response = await fetch(url, { headers, signal });
  if (!response.ok) throw new DownloadError(url, response.status, response.statusText);

  const lengthHeader = response.headers.get('content-length');
  const total = lengthHeader ? Number.parseInt(lengthHeader, 10) : Number.NaN;
  if (!response.body || !Number.isFinite(total) || total <= 0) {
    const data = await response.arrayBuffer();
    onBytes?.(data.byteLength, Number.NaN);
    return data;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.length;
      onBytes?.(loaded, total);
    }
  }

  const data = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data.buffer;
}

/**
 * One signal that aborts when any of `signals` does (an operation's own cancel and the scene's dispose), and
 * `release()`, which removes its listeners from those signals once the operation is over. The model, generation and
 * scene signals live for the whole visit, so without `release` every finished load would leave listeners (and its
 * controller) on them (DEVCR-V3 H4). Written out instead of `AbortSignal.any` to control exactly that lifetime.
 */
export function linkSignals(...signals: Array<AbortSignal | undefined>): { signal: AbortSignal; release: () => void } {
  const present = signals.filter((s): s is AbortSignal => !!s);
  const controller = new AbortController();
  const aborted = present.find((s) => s.aborted);
  if (aborted) {
    controller.abort(aborted.reason);
    return { signal: controller.signal, release: () => undefined };
  }
  const release = () => present.forEach((s) => s.removeEventListener('abort', onAbort));
  function onAbort(event: Event) {
    controller.abort((event.target as AbortSignal).reason);
    release();
  }
  present.forEach((s) => s.addEventListener('abort', onAbort));
  return { signal: controller.signal, release };
}

/** `promise`, unless `signal` aborts first; then `'aborted'`. */
export function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T | 'aborted'> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => resolve('aborted');
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
