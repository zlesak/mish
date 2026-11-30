// Randomness is a parameter (AR-05). SECURITY (DEVCR MAJOR-4, main 30. 11., overrides the R41 note "seed from
// attemptId"): whoever knows the generator's input can recompute the plan and undo every shuffle, which gives back the
// author order = the ordering key. The server therefore passes a CSPRNG-backed Rng, e.g.
//   () => crypto.randomInt(2 ** 32) / 2 ** 32
// The plan is stored in the attempt (stable after a reload), so production needs no determinism. seededRng is for
// tests and tooling only; if it is ever used on the server, its seed must be a CSPRNG secret the student never sees –
// never attemptId, quizId, userId or a time.

/** Uniform number in [0, 1). */
export type Rng = () => number;

/**
 * cyrb128 → sfc32: a small deterministic generator for tests. Not a CSPRNG. A seed must never be derivable from
 * anything the student sees (not attemptId); production passes a crypto-backed Rng to createAttemptPlan instead.
 */
export function seededRng(seed: string): Rng {
  let h1 = 1779033703,
    h2 = 3144134277,
    h3 = 1013904242,
    h4 = 2773480762;
  for (let i = 0; i < seed.length; i++) {
    const k = seed.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  let a = (h1 ^ h2 ^ h3 ^ h4) >>> 0,
    b = (h2 ^ h1) >>> 0,
    c = (h3 ^ h1) >>> 0,
    d = (h4 ^ h1) >>> 0;
  return () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    const t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    const r = (t + d) | 0;
    c = (c + r) | 0;
    return (r >>> 0) / 4294967296;
  };
}

/** Fisher–Yates on a copy (R41). A generator returning out-of-range values cannot index outside the array. */
export function shuffle<T>(list: readonly T[], rng: Rng): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const r = rng();
    // NaN and values outside [0, 1) (a broken generator) take index 0 instead of reading outside the array.
    const j = r >= 0 && r < 1 ? Math.floor(r * (i + 1)) : 0;
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}
