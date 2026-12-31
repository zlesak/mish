/* global __ENV */
// k6 measurement of the chapter search (M3-11, follow-up of M2-9: "Search result cap: not now; measure in k6, paging
// rather than a silent cap"). Since PV-11 (SRC-025) `GET /api/search/chapters?q=` returns at most `limit` hits (1–50,
// default 50) with snippets, counted after the access filter (docs/api/search.yaml). The probe word is in all chapters,
// so every chapter matches and the server filters all of them: the worst case; the answer has min(size, 50) elements.
// For each size in SIZES the script creates and publishes chapters up to that count (as the teacher),
// then reads the search 30 times as a student and records time and payload per size, next to the paged `listChapters`
// with `name` for comparison. Informational: the output table decides whether the search is paged (report to main).
//
//   docker run --rm --network host -v "$PWD/perf/k6:/k6:ro" -e BASE_URL=https://localhost:9543 \
//     grafana/k6:1.0.0 run /k6/search-cap.js          # SIZES=100,250,500,1000 by default (nfr.md: 500 chapters)
//
// Leaves the chapters behind (they would need version-checked deletes one by one): run it last, on a stack that is
// thrown away. Needs the seed (a published model for the chapters' main model).
import { check, fail, sleep } from 'k6';
import { Gauge, Trend } from 'k6/metrics';
import { call, login } from './lib/client.js';
import { SEARCH_WORD, searchChapterInput, thresholdLines } from './lib/plan.js';
import { newRunId } from './lib/setup.js';

const SIZES = (__ENV.SIZES || '100,250,500,1000').split(',').map(Number);
const READS = Number(__ENV.READS || 30);

const searchMs = Object.fromEntries(SIZES.map((n) => [n, new Trend(`search_ms_n${n}`, true)]));
const listMs = Object.fromEntries(SIZES.map((n) => [n, new Trend(`list_paged_ms_n${n}`, true)]));
const searchBytes = Object.fromEntries(SIZES.map((n) => [n, new Gauge(`search_bytes_n${n}`)]));
/** The default (and maximum) `limit` of the search (SRC-025): the most hits one answer carries. */
const SEARCH_LIMIT = 50;
const searchElements = Object.fromEntries(SIZES.map((n) => [n, new Gauge(`search_elements_n${n}`)]));

export const options = {
  insecureSkipTLSVerify: true,
  scenarios: { measure: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '30m' } },
  thresholds: {
    // Informational: the nfr.md API target on the size the NFR names (500 chapters); a miss is a finding, not a bug.
    ...Object.fromEntries(SIZES.map((n) => [`search_ms_n${n}`, ['p(95)<300']])),
    checks: ['rate==1'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'max'],
};

export function setup() {
  const teacher = login(__ENV.TEACHER || 'alice');
  const student = login('bart');
  if (!teacher || !student) fail('alice or bart could not sign in');
  const models = call(teacher, 'GET', '/api/models?size=1&state=published', {
    op: 'seed',
    extraTags: { scope: 'seed' },
    expected: [200],
  });
  const model = models.json('elements.0');
  if (!model) fail('no published model: deploy the stack with SEED=1');
  return { teacher, student, mainModelId: model.id, runId: newRunId() };
}

export default function (data) {
  let created = 0;
  for (const size of SIZES) {
    while (created < size) {
      created += 1;
      sleep(0.03); // seeding pace ~65 r/s: the `api` zone allows 100 r/s per address (a first run hit 429 at chapter 860)
      const seeded = call(data.teacher, 'POST', '/api/chapters', {
        op: 'seed',
        extraTags: { scope: 'seed' },
        runId: data.runId,
        body: searchChapterInput(created, data.runId, data.mainModelId),
        expected: [201],
      });
      if (!check(seeded, { 'chapter created': (r) => r.status === 201 }))
        fail(`create ${created}: ${seeded.status} ${seeded.body}`);
      const chapter = seeded.json();
      const published = call(data.teacher, 'POST', `/api/chapters/${chapter.id}/publish`, {
        op: 'seed',
        extraTags: { scope: 'seed' },
        runId: data.runId,
        body: { version: chapter.version, access: { audience: 'all-authenticated' } },
        expected: [200, 202],
      });
      check(published, { 'chapter published': (r) => r.status === 200 || r.status === 202 });
    }
    // The search index is fed by an outbox consumer (AS-05): wait until a full answer (min(size, limit)) is findable;
    // the hits are capped by `limit`, so all `size` cannot be counted from the answer (see the newest-chapter wait).
    let found = 0;
    for (let attempt = 0; attempt < 120 && found < Math.min(size, SEARCH_LIMIT); attempt += 1) {
      found = call(data.student, 'GET', `/api/search/chapters?q=${SEARCH_WORD}%20${data.runId}`, {
        op: 'search-wait',
        expected: [200],
      }).json().length;
      if (found < Math.min(size, SEARCH_LIMIT)) sleep(1);
    }
    check(found, {
      [`the first ${Math.min(size, SEARCH_LIMIT)} of ${size} chapters indexed`]: (n) =>
        n === Math.min(size, SEARCH_LIMIT),
    });
    // The first 50 by name were indexed rounds ago; wait for the newest chapter of this round too (its padded number is
    // in its name only, and every word must match: exactly one hit), so the measurement filters all `size` matches.
    const newest = `${SEARCH_WORD}%20${data.runId}%20${String(size).padStart(5, '0')}`;
    let newestFound = 0;
    for (let attempt = 0; attempt < 120 && newestFound !== 1; attempt += 1) {
      newestFound = call(data.student, 'GET', `/api/search/chapters?q=${newest}`, {
        op: 'search-wait',
        expected: [200],
      }).json().length;
      if (newestFound !== 1) sleep(1);
    }
    check(newestFound, { [`newest chapter ${size} indexed`]: (n) => n === 1 });
    for (let read = 0; read < READS; read += 1) {
      const response = call(data.student, 'GET', `/api/search/chapters?q=${SEARCH_WORD}%20${data.runId}`, {
        op: 'search',
        expected: [200],
      });
      searchMs[size].add(response.timings.duration);
      searchBytes[size].add(response.body.length);
      searchElements[size].add(response.json().length);
      const paged = call(data.student, 'GET', `/api/chapters?name=${SEARCH_WORD}&size=20`, {
        op: 'list-paged',
        expected: [200],
      });
      listMs[size].add(paged.timings.duration);
    }
  }
}

/** The table the runbook needs: per size p95 of the search, its payload and element count, and the paged list for comparison. */
export function handleSummary(data) {
  const value = (name, stat) => data.metrics[name]?.values?.[stat];
  const rows = SIZES.map((n) => {
    const row = [
      n,
      value(`search_ms_n${n}`, 'p(95)'),
      value(`search_bytes_n${n}`, 'value'),
      value(`search_elements_n${n}`, 'value'),
      value(`list_paged_ms_n${n}`, 'p(95)'),
    ];
    return row.map((cell) => (typeof cell === 'number' ? Math.round(cell * 10) / 10 : cell)).join('\t');
  });
  const text = ['chapters\tsearch p95 ms\tsearch bytes\tsearch elements\tpaged list p95 ms', ...rows].join('\n');
  return { stdout: `\n${text}\n\n${thresholdLines(data).join('\n')}\n` };
}
