// Time of an attempt (ADR 0006 R44, AR-05): pure functions over the server's clock. The module reads the time once per
// request from its Clock port and passes it here, so every edge (deadline, tolerance, close job) is testable with a
// fixed instant to the millisecond.

/** R44: writes and the submission are accepted up to `deadline + 15 s` inclusive (slow mobile line + client lead). */
export const TOLERANCE_MS = 15_000;

/** The clock of the module (AR-05). Production: `() => new Date()`; tests move it. */
export type Clock = () => Date;
export const ASSESSMENT_CLOCK = Symbol('mish.assessment.clock');

/** ASM-002/003: start + limit in minutes; no deadline for a quiz without a limit (0). */
export function deadlineOf(startedAt: Date, timeLimitMinutes: number): Date | null {
  return timeLimitMinutes > 0 ? new Date(startedAt.getTime() + timeLimitMinutes * 60_000) : null;
}

/** When the attempt stops accepting writes and the close job may close it; null = never by itself (ASM-019). */
export function closesAt(deadline: Date | null): Date | null {
  return deadline === null ? null : new Date(deadline.getTime() + TOLERANCE_MS);
}

/** ASM-047: still accepting a write or a submission at `now` (tolerance bound included). */
export function acceptsWrites(deadline: Date | null, now: Date): boolean {
  return deadline === null || now.getTime() <= deadline.getTime() + TOLERANCE_MS;
}

/** ASM-006: whole seconds until the deadline, never negative, without the tolerance; null without a limit. */
export function remainingSeconds(deadline: Date | null, now: Date): number | null {
  if (deadline === null) return null;
  return Math.max(0, Math.floor((deadline.getTime() - now.getTime()) / 1000));
}
