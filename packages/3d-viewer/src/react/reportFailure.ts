import { VIEWER_FAILURE_EVENT, type ViewerFailureDetail } from '@mish/rum/viewer';
import { DownloadError, isDownloadFailure } from '../scene/download';

// Leaving a page breaks its own downloads, and no order of events tells it in time: Chromium can deliver the failure
// between two `pagehide` listeners, WebKit before `pagehide` – right before or after `beforeunload`, long before if the
// next page is slow. So a failure that leaving could cause waits, and is dropped if the page goes meanwhile.
const HOLD_MS = 3_000;
/** How long a `beforeunload` counts: the next page may take long. A leave the user cancels only delays reports. */
const LEAVING_MS = 30_000;
let leaving = false;
/** The end of that time; set while it runs. */
let asked: ReturnType<typeof setTimeout> | undefined;
/** Counts `pagehide`: a timer set before one is void, also after a return from the back/forward cache. */
let left = 0;

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    clearTimeout(asked);
    asked = setTimeout(() => (asked = undefined), LEAVING_MS);
  });
  window.addEventListener('pagehide', () => {
    leaving = true;
    left++;
  });
  window.addEventListener('pageshow', () => {
    leaving = false;
    clearTimeout(asked);
    asked = undefined;
  });
}

function hold(send: () => void): void {
  const since = left;
  setTimeout(() => {
    if (since !== left) return;
    if (asked) hold(send);
    else send();
  }, HOLD_MS);
}

function dispatch(kind: ViewerFailureDetail['kind'], error?: unknown): void {
  if (leaving) return;
  const status = error instanceof DownloadError ? error.status : undefined;
  const send = () => {
    try {
      const detail: ViewerFailureDetail = {
        kind,
        errorName: error === undefined || error instanceof Error ? (error?.name ?? 'Error') : 'NonError',
        status,
      };
      window.dispatchEvent(new CustomEvent(VIEWER_FAILURE_EVENT, { detail }));
    } catch (reportingError) {
      // Reporting must never break the viewer.
      console.warn('@mish/3d-viewer: the failure could not be reported', reportingError);
    }
  };
  // Leaving causes no HTTP answer, no render error and no missing WebGL.
  if (status !== undefined || kind === 'render' || kind === 'webgl-unavailable') return send();
  hold(send);
}

/** The viewer itself failed (VO-03): a render error, or no WebGL 2. */
export function reportViewerFailure(kind: 'render' | 'webgl-unavailable', error?: unknown): void {
  dispatch(kind, error);
}

/** A loading operation of the scene failed (VO-03). */
export function reportLoadFailure(error: unknown): void {
  dispatch(isDownloadFailure(error) ? 'download' : 'load', error);
}

/** Reports a lost WebGL context of `canvas`; call the returned function before disposing, which loses it on purpose. */
export function watchContextLoss(canvas: HTMLCanvasElement): () => void {
  const lost = () => dispatch('webgl-lost');
  canvas.addEventListener('webglcontextlost', lost);
  return () => canvas.removeEventListener('webglcontextlost', lost);
}
