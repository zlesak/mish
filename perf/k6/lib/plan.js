// Pure helpers of the k6 scenarios (M3-11, #130): names, the timeline of one student, the quiz that is created for the
// run and the answers a student sends. No k6 imports and no I/O, so Vitest (e2e project) tests them and k6 runs the
// same file. Everything here is deterministic: the same index gives the same offsets, so two runs are comparable.

/** The load model of docs/nfr.md "Kapacita": 300 writers, start within 2 min, a save per ~10 s, submit in the last minute. */
/** @type {Readonly<{ users: number, startWindowS: number, savePeriodS: number, examS: number, submitWindowS: number, jobClosedEvery: number }>} */
export const MODEL = Object.freeze({
  users: 300,
  startWindowS: 120,
  savePeriodS: 10,
  examS: 600,
  submitWindowS: 60,
  /** Every 10th student never submits: the close job ends that attempt at its deadline + 15 s (R44). */
  jobClosedEvery: 10,
});

/** Test-realm user `k6-student-001`: a low-entropy name that exists only in the test realm of a staging-like stack. */
export function studentName(index) {
  return `k6-student-${String(index + 1).padStart(3, '0')}`;
}

/** When student `index` of `count` starts, seconds after the run begins: evenly over the window (the "teacher's command"). */
export function startOffsetS(index, count, windowS = MODEL.startWindowS) {
  return (index / count) * windowS;
}

/**
 * When student `index` submits, seconds after the run begins: inside the last `windowS` of the exam. The index is
 * spread by a multiplier coprime to `count`, so students that started next to each other do not submit next to each
 * other (a class does not finish in the order it started), and the 300 submissions fill the minute evenly.
 */
export function submitOffsetS(index, count, examS = MODEL.examS, windowS = MODEL.submitWindowS) {
  let step = Math.max(1, Math.round(count * 0.618));
  while (gcd(step, count) !== 1) step += 1;
  return examS - windowS + (((index * step) % count) / count) * windowS;
}

function gcd(a, b) {
  return b === 0 ? a : gcd(b, a % b);
}

/** Does student `index` leave the attempt to the close job (no submit)? */
export function closedByJob(index, every = MODEL.jobClosedEvery) {
  return every > 0 && index % every === every - 1;
}

/** Seconds between two saves of one student: the period, +-20 % by index so the class does not save in lockstep. */
export function savePauseS(index, round, period = MODEL.savePeriodS) {
  const phase = ((index * 7 + round * 3) % 11) / 10; // 0..1
  return period * (0.8 + 0.4 * phase);
}

/** Expected saves per second of the whole class: `users / period` (nfr.md says ~30/s for 300 and 10 s). */
export function expectedSaveRate(users = MODEL.users, period = MODEL.savePeriodS) {
  return users / period;
}

/**
 * The quiz of the run: five of the six question types (TEXTURE_CLICK needs a seeded model and texture and its answers
 * are letters, not a different server path), keys use temporary item ids that the server replaces (QZ-037). Every
 * text carries the run id so a leftover quiz of an aborted run is recognisable.
 * @param {string} runId
 * @param {{ timeLimit?: number, chapterId?: string | null }} [options]
 */
export function examQuizInput(runId, options = {}) {
  const item = (id, text) => ({ itemId: id, text });
  return {
    name: `k6 zkouškové ${runId}`,
    description: 'Synthetic quiz of a k6 load run; safe to delete.',
    timeLimit: options.timeLimit ?? 11,
    maxAttempts: 2,
    showCorrectAnswers: false,
    ...(options.chapterId ? { chapterId: options.chapterId } : {}),
    questions: [
      {
        type: 'SINGLE_CHOICE',
        questionText: 'Jedna možnost',
        points: 1,
        options: [item('a', 'první'), item('b', 'druhá'), item('c', 'třetí')],
        key: { type: 'SINGLE_CHOICE', correctItemId: 'b' },
      },
      {
        type: 'MULTIPLE_CHOICE',
        questionText: 'Více možností',
        points: 2,
        options: [item('a', 'první'), item('b', 'druhá'), item('c', 'třetí'), item('d', 'čtvrtá')],
        key: { type: 'MULTIPLE_CHOICE', correctItemIds: ['a', 'c'] },
      },
      {
        type: 'OPEN_TEXT',
        questionText: 'Otevřená odpověď',
        points: 2,
        placeholder: '',
        key: { type: 'OPEN_TEXT', acceptableAnswers: ['femur'], exactMatch: false },
      },
      {
        type: 'MATCHING',
        questionText: 'Přiřazení',
        points: 3,
        leftItems: [item('l1', 'levá 1'), item('l2', 'levá 2'), item('l3', 'levá 3')],
        rightItems: [item('r1', 'pravá 1'), item('r2', 'pravá 2'), item('r3', 'pravá 3')],
        key: { type: 'MATCHING', correctMatches: { l1: 'r1', l2: 'r2', l3: 'r3' } },
      },
      {
        type: 'ORDERING',
        questionText: 'Řazení',
        points: 3,
        items: [item('o1', 'krok 1'), item('o2', 'krok 2'), item('o3', 'krok 3'), item('o4', 'krok 4')],
        key: { type: 'ORDERING', correctOrder: ['o1', 'o2', 'o3', 'o4'] },
      },
    ],
  };
}

/**
 * A StudentAnswer for an attempt question (studentský tvar from `startQuizAttempt`) that is valid for the server and
 * differs from round to round, so a save really writes. Returns null for a type the load model does not answer.
 * @param {Record<string, any>} question
 * @param {number} round
 */
export function answerFor(question, round) {
  switch (question.type) {
    case 'SINGLE_CHOICE':
      return { type: 'SINGLE_CHOICE', itemId: question.options[round % question.options.length].itemId };
    case 'MULTIPLE_CHOICE': {
      const ids = question.options.map((o) => o.itemId);
      return { type: 'MULTIPLE_CHOICE', itemIds: ids.filter((_, i) => (i + round) % 2 === 0) };
    }
    case 'OPEN_TEXT':
      return { type: 'OPEN_TEXT', text: round % 2 === 0 ? 'femur' : `odpověď ${round}` };
    case 'MATCHING': {
      const rights = question.rightItems.map((r) => r.itemId);
      return {
        type: 'MATCHING',
        matches: Object.fromEntries(question.leftItems.map((l, i) => [l.itemId, rights[(i + round) % rights.length]])),
      };
    }
    case 'ORDERING': {
      const ids = question.items.map((i) => i.itemId);
      const shift = round % ids.length;
      return { type: 'ORDERING', order: [...ids.slice(shift), ...ids.slice(0, shift)] };
    }
    default:
      return null;
  }
}

/** The question a student works on in `round` (cycles through the answerable ones) and the next clientSeq for it. */
export function nextWrite(questions, savedSeqByQuestion, round) {
  const answerable = questions.filter((q) => answerFor(q, 0) !== null);
  const question = answerable[round % answerable.length];
  const clientSeq = (savedSeqByQuestion[question.questionId] ?? 0) + 1;
  return { question, clientSeq, answer: answerFor(question, round) };
}

/**
 * A UUID-shaped Idempotency-Key from the run id and a counter: 10 hex digits of the run id, then the counter in 20, so
 * every (run, counter) pair is a different key and no digit of either is cut off.
 */
export function idempotencyKey(runId, counter) {
  const run = runId
    .replace(/[^0-9a-f]/gi, '0')
    .slice(-10)
    .padStart(10, '0');
  const hex = `${run}${counter.toString(16).padStart(20, '0')}`.slice(0, 30);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(12, 15)}-8${hex.slice(15, 18)}-${hex.slice(18, 30)}`;
}

/**
 * Bulkhead verdict (nfr.md "Odezva API při převodu modelu", ADR 0005 R29): the p95 of the API while two 150 MB model
 * jobs run must stay at or under `maxMs`. The first draft also asked for 2x the quiet p95; the user dropped it (1. 12.
 * 2026): with one Node event loop and a quiet p95 of ~10 ms, 2x (20 ms) is unreachable. `ratio` stays in the result
 * as information. All values in milliseconds.
 */
export function bulkheadVerdict(quietP95, loadedP95, { maxMs = 100 } = {}) {
  return {
    ok: loadedP95 <= maxMs,
    quietP95,
    loadedP95,
    ratio: quietP95 > 0 ? loadedP95 / quietP95 : Number.POSITIVE_INFINITY,
    limit: maxMs,
  };
}

/**
 * The bulkhead verdict from the summary file bulkhead.js writes (SUMMARY_FILE): p(95) of `/api` requests with the phase tag `quiet` and `loaded`
 * (bulkhead.js declares both as thresholds so they appear in its summary file under these names).
 */
export function verdictFromSummary(summary) {
  const p95 = (phase) => {
    const metric = summary.metrics?.[`http_req_duration{scope:api,phase:${phase}}`];
    const value = metric?.values?.['p(95)'] ?? metric?.['p(95)']; // handleSummary data, or a --summary-export file
    if (typeof value !== 'number') throw new Error(`summary has no p(95) of http_req_duration for phase ${phase}`);
    return value;
  };
  return bulkheadVerdict(p95('quiet'), p95('loaded'));
}

/** Chapter bodies for the search-cap measurement: every one has the probe word in its name and in its text. */
export const SEARCH_WORD = 'k6hledani';
export function searchChapterInput(index, runId, mainModelId) {
  return {
    name: `${SEARCH_WORD} ${runId} ${String(index).padStart(5, '0')}`,
    description: `Synthetic chapter ${index} of a k6 search measurement; safe to delete.`,
    mainModelId,
    subchapterModels: [],
    content: {
      blocks: [
        { id: 'h', type: 'header', data: { text: `Kapitola ${index}`, level: 1 } },
        {
          id: 'p',
          type: 'paragraph',
          data: { text: `Text ${SEARCH_WORD} kapitoly ${index}, ${'kost svaly klouby '.repeat(20)}` },
        },
      ],
    },
  };
}

/** "ok  metric: p(95)<300" lines of a k6 `handleSummary` data object, for scripts that replace the default report. */
export function thresholdLines(data) {
  const lines = [];
  for (const [metric, body] of Object.entries(data.metrics ?? {})) {
    for (const [expression, result] of Object.entries(body.thresholds ?? {}))
      lines.push(`${result.ok ? 'ok  ' : 'FAIL'} ${metric}: ${expression}`);
  }
  return lines;
}
