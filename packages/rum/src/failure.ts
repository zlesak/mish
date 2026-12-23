/**
 * How a failure of a part of a page reaches RUM (VO-03, FE-07): of the 3D viewer, and of a lazily loaded section whose
 * code did not arrive (`LazySection` of @mish/ui). Both run in remotes, which may not import the shell, so they
 * dispatch {@link FAILURE_EVENT} on `window` and the shell forwards it. A window event, not module state: it works
 * however many copies of this module the page holds. The detail holds only closed values – never the error's text,
 * which may name a URL or a file.
 */
export const FAILURE_EVENT = 'mish:failure';

/**
 * `render` – the viewer crashed; `webgl-unavailable` – no WebGL 2; `webgl-lost` – the context was lost; `download` – a
 * file of the model did not arrive; `load` – anything else that stopped loading or showing it (parsing, a worker);
 * `chunk` – the code of a lazy section did not arrive.
 */
export const FAILURE_KINDS = ['render', 'webgl-unavailable', 'webgl-lost', 'download', 'load', 'chunk'] as const;

export interface FailureDetail {
  readonly kind: (typeof FAILURE_KINDS)[number];
  /** The error class (`Error.name`). */
  readonly errorName: string;
  /** HTTP status of a refused download. */
  readonly status?: number | undefined;
}
