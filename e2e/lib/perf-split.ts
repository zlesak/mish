// The two halves of specs/perf.spec.ts (#336; projects perf-a and perf-b in playwright.config.ts, on CI the jobs
// `E2E (perf 1/2)` and `2/2`). perf-a: the tests whose titles match PERF_A (~2.8 min on CI); perf-b: every other perf
// test (~2.9 min), so a new perf test lands in perf-b. perf-split.test.ts checks that PERF_A matches exactly the
// titles of PERF_A_TITLES, so a renamed test fails there instead of silently moving to perf-b.

/** The perf-a titles (the start of each): the M2 routes signed in, the overview, the first model display. */
export const PERF_A_TITLES = [
  'M2 routes signed in',
  'the overview /dashboard signed in',
  'first display of the seeded model',
] as const;

/** Matches the perf-a tests (Playwright's `grep`: project, file, title and tags in one string). */
export const PERF_A = new RegExp(PERF_A_TITLES.map((t) => t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|'));
