/* global __ENV, __VU */
// k6 load test "zkouškové" (M3-11, #130, docs/nfr.md "Kapacita"): a whole year writes one quiz.
//
//   300 students start within 2 min  ->  each saves an answer every ~10 s (~30 saves/s together) for 10 min
//   ->  270 students (90 %) submit by hand within the last minute (540-600 s); the other 30 are left to the close job
//       (deadline + 15 s, R44). The quiz limit is start + 13 min, so those 30 close 3-5 min AFTER the manual submits, not in
//       the same minute: the combined peak (270 manual + 30 automatic in one minute, nfr.md, ASM-013) is not measured here.
//
// All 300 students come from this one address, like a class behind a university NAT: the run therefore also proves the
// nginx zones (`api`, `submit`, `attempt-write`, `login`) are sized for it - any 429 fails the run.
//
// Thresholds (nfr.md "Odezva API", "Chybovost při zátěži"): p(95) < 300 ms for every /api request and for start, save and
// submit on their own; http_req_failed < 1 %; no 429; every close-job attempt has its result.
//
//   perf/k6/create-users.sh                       # once per stack: 300 test-realm students
//   docker run --rm --network host -v "$PWD/perf/k6:/k6:ro" -e BASE_URL=https://localhost:9543 \
//     grafana/k6:1.0.0 run /k6/exam.js
//
// Short rehearsal of the same flow: -e SCALE=0.05 -e USERS=20 (every time constant of the model x 0.05).
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';
import { call } from './lib/client.js';
import { MODEL, closedByJob, nextWrite, savePauseS, startOffsetS, submitOffsetS } from './lib/plan.js';
import { USERS, createExamQuiz, deleteExamQuiz, newRunId, signIn } from './lib/setup.js';

const SCALE = Number(__ENV.SCALE || 1);
const START_WINDOW_S = MODEL.startWindowS * SCALE;
const EXAM_S = MODEL.examS * SCALE;
const SUBMIT_WINDOW_S = MODEL.submitWindowS * SCALE;
const SAVE_PERIOD_S = MODEL.savePeriodS * SCALE;
/** Quiz limit in minutes: longer than the last submit (EXAM_S) plus the start window, so a submit is never late. */
const TIME_LIMIT_MIN = Math.ceil((EXAM_S + START_WINDOW_S + 60) / 60);
/** Reserve run (nfr.md "Rezerva", 600 users): degrades, must not crash; performance thresholds are not required. */
const RESERVE = __ENV.RESERVE === '1';

const jobClosedOk = new Rate('job_closed_attempts_have_result');
const lateSubmits = new Counter('submits_not_in_time');

const api = (name) => (RESERVE ? [] : [name]);
export const options = {
  insecureSkipTLSVerify: true, // the compose stack has a self-signed certificate
  setupTimeout: '10m', // 300 password grants: Keycloak hashes (CPU bound), the login zone allows 30/s
  scenarios: {
    exam: {
      executor: 'per-vu-iterations',
      vus: USERS,
      iterations: 1,
      maxDuration: `${Math.ceil(EXAM_S + START_WINDOW_S + 300)}s`,
    },
  },
  thresholds: {
    'http_req_duration{scope:api}': api('p(95)<300'),
    'http_req_duration{op:start}': api('p(95)<300'),
    'http_req_duration{op:save}': api('p(95)<300'),
    'http_req_duration{op:submit}': api('p(95)<300'),
    'http_req_failed{scope:api}': ['rate<0.01'],
    'http_req_failed{scope:login}': ['rate<0.01'],
    'http_reqs{status:429}': ['count==0'],
    job_closed_attempts_have_result: ['rate==1'],
    submits_not_in_time: ['count==0'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  const { students, teacher } = signIn();
  const runId = newRunId();
  const { quizId } = createExamQuiz(teacher, runId, { timeLimit: TIME_LIMIT_MIN });
  return { students, teacher, quizId, runId, t0: Date.now() / 1000 };
}

const sleepUntil = (tSeconds) => sleep(Math.max(0, tSeconds - Date.now() / 1000));

export default function (data) {
  const index = __VU - 1;
  const student = data.students[index];
  const opts = (op, extra = {}) => ({ op, runId: data.runId, ...extra });

  sleepUntil(data.t0 + startOffsetS(index, USERS, START_WINDOW_S));
  const started = call(student, 'POST', '/api/attempts', {
    ...opts('start'),
    body: { quizId: data.quizId },
    expected: [200, 201],
  });
  if (!check(started, { 'start 200/201': (r) => r.status === 200 || r.status === 201 })) return;
  const attempt = started.json();
  const skewMs = Date.parse(attempt.serverNow) - Date.now(); // the deadline is the server's clock
  const savedSeq = Object.fromEntries(attempt.savedAnswers.map((a) => [a.questionId, a.savedSeq]));

  const leaveJobToClose = closedByJob(index);
  const stopSavingAt = leaveJobToClose
    ? data.t0 + EXAM_S
    : data.t0 + submitOffsetS(index, USERS, EXAM_S, SUBMIT_WINDOW_S);

  for (let round = 0; ; round += 1) {
    sleepUntil(Math.min(Date.now() / 1000 + savePauseS(index, round, SAVE_PERIOD_S), stopSavingAt));
    if (Date.now() / 1000 >= stopSavingAt) break;
    const write = nextWrite(attempt.questions, savedSeq, round);
    const saved = call(student, 'PUT', `/api/attempts/${attempt.attemptId}/answers/${write.question.questionId}`, {
      ...opts('save', { name: 'PUT /api/attempts/:id/answers/:questionId' }),
      body: { clientSeq: write.clientSeq, answer: write.answer },
      expected: [200],
    });
    if (check(saved, { 'save 200': (r) => r.status === 200 }))
      savedSeq[write.question.questionId] = saved.json().savedSeq;
  }

  if (!leaveJobToClose) {
    const open = attempt.questions.find((q) => q.type === 'OPEN_TEXT');
    const submitted = call(student, 'POST', `/api/attempts/${attempt.attemptId}/submit`, {
      ...opts('submit'),
      body: { answers: open ? [{ questionId: open.questionId, answer: { type: 'OPEN_TEXT', text: 'femur' } }] : [] },
      expected: [200, 201],
    });
    const ok = check(submitted, {
      'submit 201': (r) => r.status === 201,
      'submit completion submitted': (r) => r.status !== 201 || r.json('completion') === 'submitted',
    });
    if (!ok) lateSubmits.add(1);
    return;
  }

  // Close by the job: no submit, no read of the attempt (a read would close it lazily and hide a dead job). The result
  // must exist from the job alone, 15 s tolerance + 10 s for the job to run after the deadline.
  sleepUntil((Date.parse(attempt.deadline) - skewMs) / 1000 + 25);
  const results = call(student, 'GET', `/api/results?quizId=${data.quizId}&size=5`, {
    ...opts('close-check'),
    expected: [200],
  });
  const closed = results.status === 200 && results.json('elements').some((r) => r.completion === 'expired');
  jobClosedOk.add(closed);
}

export function teardown(data) {
  deleteExamQuiz(data.teacher, data.quizId);
}
