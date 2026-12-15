// Oracles over response bodies (the status alone misses them): D7 – a hidden object's 404 is the nonexistent object's
// 404 in body and headers; filters – a foreign and a nonexistent group give the same answer; derived views – every
// chapter id a listing, the search, a course or an access-grant listing returns is a chapter the same identity may
// read through getChapter; k ≥ 5 – the aggregates (selection heatmap, chapter reach, results overview, study impact)
// show no count of 1–4 learners and exactly the cells the fixture makes visible. Pure, unit-tested.

/** Headers that differ between any two responses and say nothing about the object. */
const VOLATILE_HEADERS = new Set([
  'date',
  'x-request-id',
  'content-length',
  'etag',
  'last-modified',
  'age',
  'keep-alive',
  'connection',
  'transfer-encoding',
]);
/** Problem fields that name the request, not the object. */
const VOLATILE_PROBLEM_FIELDS = new Set(['instance', 'requestId', 'traceId']);

export interface Observed {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The parts of a response two answers about different objects must share (D7). */
export function signature(response: Observed): { status: number; headers: string; body: string } {
  const headers = Object.entries(response.headers)
    .filter(([name]) => !VOLATILE_HEADERS.has(name.toLowerCase()))
    .map(([name, value]) => [name.toLowerCase(), value] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  // Not JSON: compared as text.
  const parsed = parseJson(response.body);
  const body =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? JSON.stringify(Object.fromEntries(Object.entries(parsed).filter(([key]) => !VOLATILE_PROBLEM_FIELDS.has(key))))
      : response.body;
  return { status: response.status, headers: JSON.stringify(headers), body };
}

/** What differs between two answers that must be the same ([] = the same). */
export function differences(a: Observed, b: Observed): string[] {
  const x = signature(a);
  const y = signature(b);
  const out: string[] = [];
  if (x.status !== y.status) out.push(`status ${x.status} ≠ ${y.status}`);
  if (x.headers !== y.headers) out.push(`headers ${x.headers} ≠ ${y.headers}`);
  if (x.body !== y.body) out.push(`body ${x.body.slice(0, 300)} ≠ ${y.body.slice(0, 300)}`);
  return out;
}

export interface PairedCell {
  readonly id: string;
  readonly label: string;
  readonly key: string;
  readonly reference: boolean;
  readonly response: Observed;
}

/**
 * Within each key, every cell is compared with the key's reference cell (the nonexistent object). With `only404`
 * (D7) only cells that actually answered 404 take part: a 403 or 200 of an existing object is the status oracle's job.
 */
export function comparePairs(cells: readonly PairedCell[], only404: boolean): { pairs: number; problems: string[] } {
  const byKey = new Map<string, PairedCell[]>();
  for (const c of cells) {
    if (only404 && c.response.status !== 404) continue;
    byKey.set(c.key, [...(byKey.get(c.key) ?? []), c]);
  }
  let pairs = 0;
  const problems: string[] = [];
  for (const [key, group] of byKey) {
    const reference = group.find((c) => c.reference);
    if (!reference) continue;
    for (const c of group) {
      if (c === reference) continue;
      pairs++;
      const diff = differences(c.response, reference.response);
      if (diff.length > 0) problems.push(`${key}: ${c.label} vs ${reference.label}: ${diff.join('; ')}`);
    }
  }
  return { pairs, problems };
}

// ---- derived views ---------------------------------------------------------------------------------------------------

/** Which part of a derived view's body names chapters. */
export type ChapterRefs =
  'elements.id' | 'array.id' | 'elements.chapterId' | 'elements.chapter.id' | 'array.chapterId' | 'course' | 'courses';

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const field = (v: unknown, name: string): unknown =>
  v && typeof v === 'object' ? (v as Record<string, unknown>)[name] : undefined;
const ids = (values: unknown[]): string[] => values.filter((v): v is string => typeof v === 'string');

/** Chapter ids a derived view's body returns. */
export function chapterIdsIn(body: string, refs: ChapterRefs): string[] {
  const parsed = JSON.parse(body) as unknown;
  const course = (c: unknown) => [
    ...ids(asArray(field(c, 'chapterIds'))),
    ...ids(asArray(field(c, 'chapters')).map((x) => field(x, 'chapterId'))),
  ];
  switch (refs) {
    case 'elements.id':
      return ids(asArray(field(parsed, 'elements')).map((e) => field(e, 'id')));
    case 'array.id':
      return ids(asArray(parsed).map((e) => field(e, 'id')));
    case 'elements.chapterId':
      return ids(asArray(field(parsed, 'elements')).map((e) => field(e, 'chapterId')));
    case 'elements.chapter.id':
      return ids(asArray(field(parsed, 'elements')).map((e) => field(field(e, 'chapter'), 'id')));
    case 'array.chapterId':
      return ids(asArray(parsed).map((e) => field(e, 'chapterId')));
    case 'course':
      return course(parsed);
    case 'courses':
      return asArray(field(parsed, 'elements')).flatMap(course);
  }
}

// ---- k ≥ 5 -----------------------------------------------------------------------------------------------------------

export const K = 5;
const BANDS = new Set(['5-9', '10-19', '20-49', '50+']);
const smallCount = (v: unknown) => typeof v === 'number' && v >= 1 && v < K;

export interface HeatmapExpectation {
  readonly learnerCount: string | null;
  /** Exactly the visible cells (x, y, band). */
  readonly cells: readonly { readonly x: number; readonly y: number; readonly learners: string }[];
}

/** Selection heatmap (analytics.yaml ModelSelectionHeatmap): bands only, exactly the fixture's cells. */
export function heatmapProblems(body: string, expected: HeatmapExpectation): string[] {
  const b = JSON.parse(body) as { learnerCount: unknown; cells: { x: number; y: number; learners: unknown }[] };
  const out: string[] = [];
  if (b.learnerCount !== null && !BANDS.has(String(b.learnerCount)))
    out.push(`learnerCount ${JSON.stringify(b.learnerCount)} is not a band of ≥ ${K}`);
  for (const c of b.cells ?? [])
    if (!BANDS.has(String(c.learners))) out.push(`cell ${c.x},${c.y}: learners ${JSON.stringify(c.learners)}`);
  if (b.learnerCount !== expected.learnerCount)
    out.push(`learnerCount ${JSON.stringify(b.learnerCount)}, fixture ${JSON.stringify(expected.learnerCount)}`);
  const seen = (b.cells ?? []).map((c) => `${c.x},${c.y}:${String(c.learners)}`).sort();
  const want = expected.cells.map((c) => `${c.x},${c.y}:${c.learners}`).sort();
  if (seen.join(' ') !== want.join(' ')) out.push(`cells [${seen.join(' ')}], fixture [${want.join(' ')}]`);
  return out;
}

export interface ReachExpectation {
  readonly learnerCount: number | null;
  /** subchapterId → expected opened / completed (null = hidden). */
  readonly subchapters: Readonly<Record<string, { readonly opened: number | null; readonly completed: number | null }>>;
}

/** Chapter reach (ChapterReach): no count below 5 on either side of a metric, exactly the fixture's visible numbers. */
export function reachProblems(body: string, expected: ReachExpectation): string[] {
  const b = JSON.parse(body) as {
    learnerCount: number | null;
    sufficient: boolean;
    subchapters: { subchapterId: string; opened: number | null; completed: number | null }[];
  };
  const out: string[] = [];
  if (smallCount(b.learnerCount) || b.learnerCount === 0) out.push(`learnerCount ${b.learnerCount} below ${K}`);
  if (b.learnerCount === null && (b.sufficient || b.subchapters.length > 0))
    out.push('learnerCount null but sufficient or subchapters present');
  for (const s of b.subchapters ?? []) {
    for (const metric of ['opened', 'completed'] as const) {
      const v = s[metric];
      if (v === null) continue;
      if (v < K) out.push(`${s.subchapterId}.${metric} ${v} below ${K}`);
      if (b.learnerCount !== null && b.learnerCount - v < K)
        out.push(`${s.subchapterId}.${metric} ${v}: the other side (${b.learnerCount - v}) is below ${K}`);
    }
  }
  if (b.learnerCount !== expected.learnerCount)
    out.push(`learnerCount ${b.learnerCount}, fixture ${expected.learnerCount}`);
  for (const [id, want] of Object.entries(expected.subchapters)) {
    const got = b.subchapters.find((s) => s.subchapterId === id);
    const g = got ? { opened: got.opened, completed: got.completed } : null;
    if (JSON.stringify(g) !== JSON.stringify(want))
      out.push(`${id}: ${JSON.stringify(g)}, fixture ${JSON.stringify(want)}`);
  }
  return out;
}

/** Study impact (QuizStudyImpact): both groups shown only when each has ≥ 5; `visible` from the fixture. */
export function studyImpactProblems(body: string, visible: boolean): string[] {
  const b = JSON.parse(body) as { readers: { count: number } | null; others: { count: number } | null };
  const out: string[] = [];
  for (const side of ['readers', 'others'] as const) {
    const g = b[side];
    if (g && g.count < K) out.push(`${side}.count ${g.count} below ${K}`);
  }
  if ((b.readers === null) !== (b.others === null)) out.push('one side shown without the other');
  if (visible && (b.readers === null || b.others === null))
    out.push('fixture has ≥ 5 on both sides, comparison hidden');
  if (!visible && (b.readers !== null || b.others !== null)) out.push('fixture has a side below 5, comparison shown');
  return out;
}

/**
 * Results overview (QuizResultsOverview): the quality analysis (wrong answers, area confusion, discrimination) only
 * from ≥ 5 first attempts of the filtered set; below that no detail (`detail` false from the fixture).
 */
export function overviewProblems(body: string, detail: boolean): string[] {
  const b = JSON.parse(body) as {
    questions: {
      questionId: string;
      wrongAnswers?: unknown[];
      areaConfusion?: unknown[] | null;
      discrimination?: number | null;
    }[];
  };
  const out: string[] = [];
  for (const q of b.questions ?? []) {
    const shown = (q.wrongAnswers?.length ?? 0) > 0 || (q.areaConfusion?.length ?? 0) > 0;
    if (!detail && shown) out.push(`${q.questionId}: detail below ${K} first attempts`);
    if (!detail && q.discrimination != null) out.push(`${q.questionId}: discrimination below 10 first attempts`);
    if (detail && !shown) out.push(`${q.questionId}: no detail although the fixture has ≥ ${K} first attempts`);
  }
  return out;
}
