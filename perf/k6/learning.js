/* global __ENV, __VU */
// k6 load test of the learning-event ingest (AN-10, PLAN-AN §5, docs/nfr.md "Odezva API"): a year reads while it writes
// an exam.
//
//   300 students (the same k6-student-001..300 as exam.js), each sends one batch of the browser collector every 30 s for
//   10 min (POST /api/learning-events, @mish/learning, R78: 3 events a batch), first batches spread over the first 30 s
//   ->  ~10 batches/s; every second batch the student "opens a new page", which asks GET /api/analytics/me/data once
//   before the collector starts (AN-8; the profile asks it too).
//
// Runs AT THE SAME TIME as exam.js (two k6 processes from this one address, like a class behind a university NAT), so the
// nginx zones `api` and `learning` see both loads together: any 429 fails the run.
//
// Thresholds: POST /api/learning-events p(95) < 100 ms; every /api request of this run p(95) < 300 ms; GET
// /api/analytics/me/data p(95) < 300 ms; http_req_failed < 1 %; no 429; every dwell event the students sent is counted
// in their own /me/data afterwards (nothing silently dropped: the objects are readable, no objection, flags on).
//
//   perf/k6/create-users.sh mishv1-e2e-keycloak-1 300                       # once per stack
//   perf/k6/seed-learning-volume.sh mishv1-e2e 3000                          # optional: a year of history per student
//   docker run --rm --network host -v "$PWD/perf/k6:/k6:ro" -e BASE_URL=https://localhost:9543 \
//     grafana/k6:1.0.0 run /k6/learning.js            # together with exam.js in a second terminal
//
// The batches need a published chapter with subchapters and its published main model: the first published chapter of
// the stack's seed (scripts/seed, SEED=1), or CHAPTER_ID. Short rehearsal: -e USERS=20 -e RUN_S=60.
import { check, fail, sleep } from 'k6';
import http from 'k6/http';
import { Rate } from 'k6/metrics';
import { BASE_URL, call } from './lib/client.js';
import {
  DWELL_PER_BATCH,
  LEARNING_MODEL,
  batchesPerStudent,
  firstBatchOffsetS,
  learningBatch,
} from './lib/learning-plan.js';
import { USERS, signIn } from './lib/setup.js';

const RUN_S = Number(__ENV.RUN_S || LEARNING_MODEL.runS);
const MODEL = { ...LEARNING_MODEL, runS: RUN_S };

const allStored = new Rate('learning_dwell_counted');

export const options = {
  insecureSkipTLSVerify: true, // the compose stack has a self-signed certificate
  setupTimeout: '10m', // 300 password grants (Keycloak hashes, zone login 30/s)
  scenarios: {
    reading: {
      executor: 'per-vu-iterations',
      vus: USERS,
      iterations: 1,
      maxDuration: `${RUN_S + MODEL.batchPeriodS + 180}s`,
    },
  },
  thresholds: {
    'http_req_duration{op:ingest}': ['p(95)<100'],
    'http_req_duration{op:me-data}': ['p(95)<300'],
    'http_req_duration{scope:api}': ['p(95)<300'],
    'http_req_failed{scope:api}': ['rate<0.01'],
    'http_req_failed{scope:login}': ['rate<0.01'],
    'http_reqs{status:429}': ['count==0'],
    learning_dwell_counted: ['rate==1'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

/** Subchapters of a chapter = its level-1 headings (the outline of @mish/content). */
const subchaptersOf = (chapter) =>
  chapter.content.blocks.filter((b) => b.type === 'header' && b.data && b.data.level === 1).map((b) => b.id);

/** The chapter the batches name: CHAPTER_ID, or the first published one with 2+ subchapters and a main model. */
function readableContent(student) {
  const seed = { op: 'seed', extraTags: { scope: 'seed' }, expected: [200] };
  let ids = __ENV.CHAPTER_ID ? [__ENV.CHAPTER_ID] : [];
  if (ids.length === 0) {
    const list = call(student, 'GET', '/api/chapters?size=50', seed);
    if (list.status === 200)
      ids = list
        .json('elements')
        .filter((c) => c.state === 'published' && c.mainModelId)
        .map((c) => c.id);
  }
  for (const chapterId of ids) {
    const detail = call(student, 'GET', `/api/chapters/${chapterId}`, seed);
    if (detail.status !== 200) continue;
    const chapter = detail.json();
    const subchapterIds = subchaptersOf(chapter);
    if (subchapterIds.length >= 2 && chapter.mainModelId)
      return { chapterId, subchapterIds, modelId: chapter.mainModelId };
  }
  return fail(
    'no published chapter with 2 subchapters and a model: deploy with SEED=1 (scripts/seed) or pass CHAPTER_ID',
  );
}

export function setup() {
  const { students } = signIn();
  const release = http.get(`${BASE_URL}/release.json`).json('version');
  if (!release) fail('release.json has no version');
  return { students, release, content: readableContent(students[0]), t0: Date.now() / 1000 + 5 };
}

const sleepUntil = (tSeconds) => sleep(Math.max(0, tSeconds - Date.now() / 1000));

function dwellCount(student) {
  const response = call(student, 'GET', '/api/analytics/me/data', { op: 'me-data', expected: [200] });
  check(response, { 'me/data 200': (r) => r.status === 200 });
  if (response.status !== 200) return null;
  const row = response.json('categories').find((c) => c.category === 'subchapter-dwell');
  return row ? row.count : null;
}

export default function (data) {
  const index = __VU - 1;
  const student = data.students[index];
  const before = dwellCount(student); // the first page of the student
  const batches = batchesPerStudent(index, USERS, MODEL);
  let accepted = 0;
  for (let round = 0; round < batches; round += 1) {
    sleepUntil(data.t0 + firstBatchOffsetS(index, USERS, MODEL.batchPeriodS) + round * MODEL.batchPeriodS);
    if (round > 0 && round % MODEL.pageEveryBatches === 0) dwellCount(student); // a new page asks before collecting
    const sent = call(student, 'POST', '/api/learning-events', {
      op: 'ingest',
      name: 'POST /api/learning-events',
      body: learningBatch(data.release, data.content, index, round),
      expected: [202],
    });
    if (check(sent, { 'ingest 202': (r) => r.status === 202 })) accepted += 1;
  }
  // Every accepted dwell is stored (written synchronously by the ingest, no outbox in between).
  const after = dwellCount(student);
  allStored.add(before !== null && after !== null && after - before === accepted * DWELL_PER_BATCH);
}
