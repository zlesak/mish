/**
 * How a failure of the 3D viewer reaches RUM (VO-03, FE-07). The viewer runs in remotes, which may not import the
 * shell, so it dispatches {@link VIEWER_FAILURE_EVENT} on `window` and the shell forwards it. A window event, not
 * module state: it works however many copies of this module the page holds. The detail holds only closed values –
 * never the error's text, which may name a URL or a file.
 */
export const VIEWER_FAILURE_EVENT = 'mish:viewer-failure';

/**
 * `render` – the viewer crashed; `webgl-unavailable` – no WebGL 2; `webgl-lost` – the context was lost; `download` – a
 * file of the model did not arrive; `load` – anything else that stopped loading or showing it (parsing, a worker).
 */
export const VIEWER_FAILURE_KINDS = ['render', 'webgl-unavailable', 'webgl-lost', 'download', 'load'] as const;

export interface ViewerFailureDetail {
  readonly kind: (typeof VIEWER_FAILURE_KINDS)[number];
  /** The error class (`Error.name`). */
  readonly errorName: string;
  /** HTTP status of a refused download. */
  readonly status?: number | undefined;
}
