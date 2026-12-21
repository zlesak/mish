import type { ModelsPublicApi } from '../../src/modules/models';

/**
 * Test helper (PV-8, DEVCR-PV-8 MAJOR-1): holds the `getAreas` call made from the frame `marker` (an own write's count,
 * inside its transaction) until `release()`, returning the areas as they were when called. Everything else passes.
 * Lets a test run a model event's consumer while the write's transaction is still open.
 */
export function gateAreas(fake: ModelsPublicApi, marker: string) {
  const original = fake.getAreas;
  let reached!: () => void;
  let release!: () => void;
  const reachedP = new Promise<void>((r) => (reached = r));
  const gate = new Promise<void>((r) => (release = r));
  let armed = true;
  (fake as { getAreas: ModelsPublicApi['getAreas'] }).getAreas = async (id) => {
    const held = armed && (new Error().stack ?? '').includes(marker);
    const snapshot = await original(id);
    if (held) {
      armed = false;
      reached();
      await gate;
    }
    return snapshot;
  };
  return {
    reached: reachedP,
    release: () => release(),
    restore: () => {
      (fake as { getAreas: ModelsPublicApi['getAreas'] }).getAreas = original;
    },
  };
}

/** Resolves when `p` settles or after `ms`, whichever comes first (never rejects; `p` is awaited later). */
export const settledWithin = (p: Promise<unknown>, ms: number): Promise<void> =>
  Promise.race([
    p.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((r) => setTimeout(r, ms)),
  ]);
