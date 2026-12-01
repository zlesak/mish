/* global __ENV */
// k6 bulkhead scenario (M3-11, #130, ADR 0005 R29): quiz traffic must not feel a heavy model job. 20 requests a second of
// ordinary student reads run first alone ("quiet"), then while two 150 MB model uploads (nfr.md: 2 concurrent uploads)
// are in the file-check and processing ("loaded"). Verdict: loaded p(95) <= 100 ms (2x quiet dropped, nfr.md)
// (perf/k6/lib/plan.js `bulkheadVerdict`, computed by bulkhead.sh from the summary export).
//
// The heavy job is perf/upload-150mb.ts, started by bulkhead.sh when this script logs BULKHEAD-LOADED-START; run the
// pair with perf/k6/bulkhead.sh, not this file alone (alone, "loaded" is just a second quiet period).
import { check, fail } from 'k6';
import exec from 'k6/execution';
import { call, login } from './lib/client.js';
import { createExamQuiz, deleteExamQuiz, newRunId } from './lib/setup.js';
import { thresholdLines } from './lib/plan.js';

const RATE = Number(__ENV.RATE || 20);
const QUIET_S = Number(__ENV.QUIET_S || 60);
const GAP_S = Number(__ENV.GAP_S || 10);
const LOADED_S = Number(__ENV.LOADED_S || 150);

const scenario = (phase, startTime, duration) => ({
  executor: 'constant-arrival-rate',
  rate: RATE,
  timeUnit: '1s',
  duration: `${duration}s`,
  startTime: `${startTime}s`,
  preAllocatedVUs: 20,
  maxVUs: 100,
  exec: 'read',
  tags: { phase },
});

export const options = {
  insecureSkipTLSVerify: true,
  scenarios: {
    quiet: scenario('quiet', 0, QUIET_S),
    loaded: scenario('loaded', QUIET_S + GAP_S, LOADED_S),
  },
  thresholds: {
    // Declared so both submetrics are in the summary file (the verdict reads them). Only `loaded` p(95) < 100 ms is the
    // criterion; `quiet` < 100 ms is a sanity check of the baseline.
    'http_req_duration{scope:api,phase:quiet}': ['p(95)<100'],
    'http_req_duration{scope:api,phase:loaded}': ['p(95)<100'],
    'http_req_failed{scope:api}': ['rate<0.01'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  const teacher = login(__ENV.TEACHER || 'alice');
  const student = login('bart');
  if (!teacher || !student) fail('alice or bart could not sign in');
  const runId = newRunId();
  const { quizId } = createExamQuiz(teacher, runId, { timeLimit: 5 });
  return { teacher, student, quizId, runId };
}

/** One read per iteration, cycling through what a student does around a quiz: list, detail, own attempts. */
export function read(data) {
  if (exec.scenario.name === 'loaded' && exec.scenario.iterationInTest === 0) console.log('BULKHEAD-LOADED-START');
  const n = exec.scenario.iterationInTest % 3;
  const path = ['/api/quizzes?size=20', `/api/quizzes/${data.quizId}/summary`, `/api/attempts?quizId=${data.quizId}`][
    n
  ];
  const response = call(data.student, 'GET', path, { op: `read-${n}`, runId: data.runId, expected: [200] });
  check(response, { 'read 200': (r) => r.status === 200 });
}

export function teardown(data) {
  deleteExamQuiz(data.teacher, data.quizId);
}

export function handleSummary(data) {
  const p95 = (phase) => data.metrics[`http_req_duration{scope:api,phase:${phase}}`]?.values?.['p(95)'];
  const text = `\nquiet p(95) ${p95('quiet')} ms, loaded p(95) ${p95('loaded')} ms\n${thresholdLines(data).join('\n')}\n`;
  return { stdout: text, [__ENV.SUMMARY_FILE || '/dev/null']: JSON.stringify(data) };
}
