/* global __ENV */
// k6 calibration of the nginx rate-limit zones (M3-11, #130, ADR 0006 R52): a whole class behind ONE address must never
// get a 429, a loop of one client must. The values in infra/nginx/templates/default.conf.template are "k potvrzení"
// until this passes (docs/runbooks/local-stack.md, table "Omezení počtu požadavků").
//
// The class (300 students from this one address) goes through the worst moments of an exam, back to back:
//   login   every student signs in (password grant) and refreshes the token within LOGIN_SPREAD_S (zone `login`, 30 r/s,
//           burst 300; a browser login is ~2 requests, so 600 requests in 10 s is the design point)
//   start   300 attempts start within START_SPREAD_S on the teacher's command (zone `submit`, 20 r/s, burst 300)
//   save    every student saves at the same instant, one token each (zone `attempt-write`, 5 r/s per token, burst 20)
//   submit  300 submits within SUBMIT_SPREAD_S, the auto-submit at expiry (zone `submit`)
// then `abuse` proves the other direction on a separate user: a loop of saves of one token and a loop of starts are cut by
// 429, a second token from the same address is not, and the address recovers after the zone refills.
//
// Run: perf/k6/create-users.sh once, then (same docker run as exam.js)  run /k6/zones.js
// Probe the margin: -e LOGIN_SPREAD_S=5 (informational, expected to fail the login threshold if the zone is tight).
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Rate } from 'k6/metrics';
import http from 'k6/http';
import { BASE_URL, call, fresh, login } from './lib/client.js';
import { nextWrite } from './lib/plan.js';
import { USERS, createExamQuiz, deleteExamQuiz, newRunId, signIn } from './lib/setup.js';

const LOGIN_SPREAD_S = Number(__ENV.LOGIN_SPREAD_S || 10);
const START_SPREAD_S = Number(__ENV.START_SPREAD_S || 10);
const SUBMIT_SPREAD_S = Number(__ENV.SUBMIT_SPREAD_S || 10);
// The login wave waits 20 s after setup(): setup signed all 300 in already and drained the zone's burst (refill 300 / 30 r/s = 10 s).
const WAVE_AT_S = { login: 20, start: 60, save: 90, submit: 110, abuse: 160 };

const loopIsCut = new Rate('abuse_loop_is_cut');
const otherTokenPasses = new Rate('abuse_other_token_passes');
const addressRecovers = new Rate('abuse_address_recovers');

export const options = {
  insecureSkipTLSVerify: true,
  setupTimeout: '10m',
  scenarios: {
    class: { executor: 'per-vu-iterations', exec: 'classStudent', vus: USERS, iterations: 1, maxDuration: '5m' },
    abuse: {
      executor: 'per-vu-iterations',
      exec: 'abuse',
      vus: 1,
      iterations: 1,
      startTime: `${WAVE_AT_S.abuse}s`,
      maxDuration: '5m',
    },
  },
  thresholds: {
    // The class: not one 429 anywhere, no failure.
    'http_reqs{status:429,scope:api}': ['count==0'],
    'http_reqs{status:429,scope:login}': ['count==0'],
    'http_req_failed{scope:api}': ['rate==0'],
    'http_req_failed{scope:login}': ['rate==0'],
    // The abuser: cut, alone, and forgiven.
    abuse_loop_is_cut: ['rate==1'],
    abuse_other_token_passes: ['rate==1'],
    abuse_address_recovers: ['rate==1'],
    checks: ['rate==1'],
  },
};

export function setup() {
  const { students, teacher } = signIn();
  const runId = newRunId();
  const { quizId } = createExamQuiz(teacher, runId, { timeLimit: 5 });
  const abuser = login('bart');
  if (!abuser) throw new Error('bart (abuser) could not sign in');
  return { students, teacher, abuser, quizId, runId, t0: Date.now() / 1000 };
}

const sleepUntil = (tSeconds) => sleep(Math.max(0, tSeconds - Date.now() / 1000));
const spread = (index, count, windowS) => (index / count) * windowS;

export function classStudent(data) {
  const index = exec.scenario.iterationInTest;
  const student = data.students[index];
  const opts = (op, extra = {}) => ({ op, runId: data.runId, ...extra });

  // 1. login: a second password grant and a refresh, ~2 requests of the token endpoint per student.
  sleepUntil(data.t0 + WAVE_AT_S.login + spread(index, USERS, LOGIN_SPREAD_S));
  const again = login(student.username);
  check(again, { 'password grant 200': (s) => s !== null });
  if (again) fresh(Object.assign(again, { expiresAt: 0 }));

  // 2. start on command.
  sleepUntil(data.t0 + WAVE_AT_S.start + spread(index, USERS, START_SPREAD_S));
  const started = call(student, 'POST', '/api/attempts', {
    ...opts('start'),
    body: { quizId: data.quizId },
    expected: [201],
  });
  if (!check(started, { 'start 201': (r) => r.status === 201 })) return;
  const attempt = started.json();
  const savedSeq = {};

  // 3. everybody saves at the same instant (one token each).
  sleepUntil(data.t0 + WAVE_AT_S.save + spread(index, USERS, 1));
  const write = nextWrite(attempt.questions, savedSeq, index);
  const saved = call(student, 'PUT', `/api/attempts/${attempt.attemptId}/answers/${write.question.questionId}`, {
    ...opts('save', { name: 'PUT /api/attempts/:id/answers/:questionId' }),
    body: { clientSeq: write.clientSeq, answer: write.answer },
    expected: [200],
  });
  check(saved, { 'save 200': (r) => r.status === 200 });

  // 4. auto-submit at expiry.
  sleepUntil(data.t0 + WAVE_AT_S.submit + spread(index, USERS, SUBMIT_SPREAD_S));
  const submitted = call(student, 'POST', `/api/attempts/${attempt.attemptId}/submit`, {
    ...opts('submit'),
    body: { answers: [] },
    expected: [201],
  });
  check(submitted, { 'submit 201': (r) => r.status === 201 });
}

/** One client that misbehaves, then a second one from the same address that must not feel it. */
export function abuse(data) {
  const bad = data.abuser;
  const good = data.students[0];
  const tolerated = { expected: [200, 201, 429], extraTags: { scope: 'abuse' }, runId: data.runId };
  const attemptOf = (session, op) => {
    const r = call(session, 'POST', '/api/attempts', {
      ...tolerated,
      op,
      body: { quizId: data.quizId },
      expected: [200, 201],
    });
    return r.status === 200 || r.status === 201 ? r.json() : null;
  };
  const attempt = attemptOf(bad, 'abuse-start');
  const goodAttempt = attemptOf(good, 'abuse-start'); // the class's own attempt (resumes it: 200 or 201)
  if (!check(attempt, { 'abuser attempt started': (a) => a !== null }) || !goodAttempt) return;

  // Loop of saves of ONE token, as fast as one VU can: over 5 r/s + burst 20 it must be cut with 429.
  const badWrite = nextWrite(attempt.questions, {}, 0);
  const path = `/api/attempts/${attempt.attemptId}/answers/${badWrite.question.questionId}`;
  let cut = 0;
  for (let seq = 1; seq <= 80; seq += 1) {
    const r = call(bad, 'PUT', path, {
      ...tolerated,
      op: 'abuse-save',
      body: { clientSeq: seq, answer: badWrite.answer },
    });
    if (r.status === 429) cut += 1;
  }
  loopIsCut.add(cut > 0);
  // ... while another student's token from the same address passes right now (a per-token zone, not a per-address one).
  const goodWrite = nextWrite(goodAttempt.questions, {}, 0);
  const other = call(good, 'PUT', `/api/attempts/${goodAttempt.attemptId}/answers/${goodWrite.question.questionId}`, {
    ...tolerated,
    op: 'abuse-other',
    body: { clientSeq: 1, answer: goodWrite.answer },
  });
  otherTokenPasses.add(other.status === 200);

  // Loop of starts (and any /api request): parallel batches from one address until a 429 shows up.
  let starts429 = 0;
  for (let batch = 0; batch < 12 && starts429 === 0; batch += 1) {
    const responses = http.batch(
      Array.from({ length: 100 }, () => [
        'POST',
        `${BASE_URL}/api/attempts`,
        JSON.stringify({ quizId: data.quizId }),
        {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${fresh(bad).access}`,
            'Idempotency-Key': `00000000-0000-4000-8000-${String(batch * 100 + Math.floor(Math.random() * 99)).padStart(12, '0')}`,
          },
          responseCallback: http.expectedStatuses(200, 201, 429),
          tags: { scope: 'abuse', op: 'abuse-start-loop', name: 'POST /api/attempts' },
        },
      ]),
    );
    starts429 += responses.filter((r) => r.status === 429).length;
  }
  loopIsCut.add(starts429 > 0);

  // The zone refills (burst / rate: 300 / 20 = 15 s for `submit`, 500 / 100 = 5 s for `api`); then the address works.
  sleep(30);
  const after = call(good, 'GET', `/api/attempts?quizId=${data.quizId}`, { op: 'abuse-recover', expected: [200] });
  addressRecovers.add(after.status === 200);
}

export function teardown(data) {
  deleteExamQuiz(data.teacher, data.quizId);
}
