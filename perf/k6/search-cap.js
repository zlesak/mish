/* global __ENV */
// k6 measurement of the unpaged chapter search (M3-11, follow-up of M2-9: "Search result cap: not now; measure in k6, paging
// rather than a silent cap"). `GET /api/search/chapters?q=` returns EVERY readable chapter that matches, not paged
// (docs/api/search.yaml). The probe word is in all chapters, so the answer has as many elements as there are chapters:
// the worst case. For each size in SIZES the script creates and publishes chapters up to that count (as the teacher),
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
        body: { version: chapter.version },
        expected: [200, 202],
      });
      check(published, { 'chapter published': (r) => r.status === 200 || r.status === 202 });
    }
    // The search index is fed by an outbox consumer (AS-05): wait until all `size` chapters are findable.
    let found = 0;
    for (let attempt = 0; attempt < 120 && found < size; attempt += 1) {
      found = call(data.student, 'GET', `/api/search/chapters?q=${SEARCH_WORD}%20${data.runId}`, {
        op: 'search-wait',
        expected: [200],
      }).json().length;
      if (found < size) sleep(1);
    }
    check(found, { [`all ${size} chapters indexed`]: (n) => n === size });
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
