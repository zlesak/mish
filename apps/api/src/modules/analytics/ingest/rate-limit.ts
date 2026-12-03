/**
 * Limits of the learning ingest (AN-043, ADR 0008 R79, S5): at most `perUser` events per window for one user and
 * `perProcess` for the whole process, counted in events, not batches (a batch of 20 counts 20, as in RUM, DEVCR-V4 F6).
 * A batch that does not fit into what is left is refused whole and counts nothing. Fixed windows in process memory:
 * one API process (ADR 0002), and a restart only forgets the counts. Per-IP limiting is nginx `limit_req
 * zone=learning`. The map is keyed by the token's subject only for the window and swept, never logged or stored.
 */
export interface LearningLimits {
  readonly perUser: number;
  readonly perProcess: number;
  readonly windowMs: number;
  readonly now: () => number;
}

export const LEARNING_LIMITS = Symbol('mish.analytics.ingest.limits');
export const LEARNING_LIMIT_DEFAULTS: LearningLimits = {
  perUser: 120,
  perProcess: 6_000,
  windowMs: 60_000,
  now: () => Date.now(),
};

interface Window {
  start: number;
  count: number;
}

/** Above this many tracked users, expired windows are swept on the next take (bounded memory under a flood). */
export const SWEEP_ABOVE = 1_000;

export class LearningRateLimit {
  private readonly process: Window = { start: 0, count: 0 };
  private readonly users = new Map<string, Window>();

  /** The process window a refusal was last logged in (one warning per window, NIT-3). */
  private warnedWindow: number | null = null;

  constructor(private readonly limits: LearningLimits) {}

  /** Users with a window in memory (tests of the sweep). */
  get trackedUsers(): number {
    return this.users.size;
  }

  /** True once per process window, for the first refusal in it: the caller logs one warning, not one per batch. */
  claimWarning(): boolean {
    if (this.warnedWindow === this.process.start) return false;
    this.warnedWindow = this.process.start;
    return true;
  }

  /** Takes `events` from both budgets: `null` = accepted, otherwise the seconds until a batch may be sent again. */
  take(sub: string, events: number): number | null {
    const now = this.limits.now();
    const fresh = (w: Window): Window => {
      if (now - w.start >= this.limits.windowMs) {
        w.start = now;
        w.count = 0;
      }
      return w;
    };
    if (this.users.size > SWEEP_ABOVE)
      for (const [key, w] of this.users) if (now - w.start >= this.limits.windowMs) this.users.delete(key);
    const proc = fresh(this.process);
    const user = fresh(this.users.get(sub) ?? { start: now, count: 0 });
    const over =
      proc.count + events > this.limits.perProcess
        ? proc
        : user.count + events > this.limits.perUser
          ? user
          : undefined;
    if (over !== undefined) return Math.max(1, Math.ceil((over.start + this.limits.windowMs - now) / 1000));
    proc.count += events;
    user.count += events;
    this.users.set(sub, user);
    return null;
  }
}

/** How many events a raw (not yet validated) body counts: its `events` length capped at the schema maximum, else 1. */
export function eventCount(body: unknown, max: number): number {
  const events = (body as { events?: unknown } | null | undefined)?.events;
  return Array.isArray(events) ? Math.min(Math.max(events.length, 1), max) : 1;
}
