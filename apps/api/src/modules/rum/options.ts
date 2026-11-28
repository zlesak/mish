export interface RumOptions {
  /**
   * RUM events (= `mish.rum` log lines) per window for the whole process: the global safety cap on log volume
   * (DEVCR-V4 F6). Default 3000 per minute (~50 lines/s). Per-IP limiting is nginx `limit_req zone=rum` (W11).
   */
  readonly maxEventsPerWindow?: number;
  readonly windowMs?: number;
  /** Clock (tests). */
  readonly now?: () => number;
}

export const RUM_OPTIONS = Symbol('mish.rum.options');

export const RUM_DEFAULTS: Required<RumOptions> = {
  maxEventsPerWindow: 3_000,
  windowMs: 60_000,
  now: () => Date.now(),
};

/** T-B1-06: the RUM body is small; anything larger is refused with 413 before it is parsed. */
export const RUM_BODY_LIMIT = '8kb';

/** At most this many events in one batch (rum.schema.ts, docs/api/rum.yaml). */
export const RUM_MAX_EVENTS = 20;
