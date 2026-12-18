// k6 smoke (W14, #15/#95 for M1): a few virtual users browsing for half a minute against the deployed stack, to prove the
// harness and catch a stack that cannot serve at all. Deliberately no performance thresholds yet: the nfr.md API
// thresholds need the quiz endpoints and staging (M3 with #27, PLAN §4); only "every check passed, no failed request".
//
//   docker run --rm --network host -v "$PWD/perf:/perf:ro" -e BASE_URL=https://localhost:9543 \
//     grafana/k6:1.0.0 run /perf/smoke.js
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'https://localhost:9543';

export const options = {
  vus: Number(__ENV.VUS || 3),
  duration: __ENV.DURATION || '30s',
  // The compose stack has a self-signed certificate.
  insecureSkipTLSVerify: true,
  thresholds: {
    checks: ['rate==1'],
    http_req_failed: ['rate==0'],
  },
};

export default function () {
  const page = http.get(`${BASE_URL}/`, { tags: { name: 'shell' } });
  check(page, {
    'shell 200': (r) => r.status === 200,
    'shell carries the CSP': (r) => (r.headers['Content-Security-Policy'] || '').includes("frame-ancestors 'none'"),
  });
  for (const remote of ['models', 'chapters', 'quizzes', 'courses']) {
    const entry = http.get(`${BASE_URL}/remotes/${remote}/remoteEntry.js`, { tags: { name: 'remoteEntry' } });
    check(entry, { 'remoteEntry 200': (r) => r.status === 200 });
  }
  const health = http.get(`${BASE_URL}/api/health`, { tags: { name: 'health' } });
  check(health, { 'api UP': (r) => r.status === 200 && r.json('status') === 'UP' });
  const oidc = http.get(`${BASE_URL}/auth/realms/mish/.well-known/openid-configuration`, { tags: { name: 'oidc' } });
  check(oidc, { 'keycloak discovery 200': (r) => r.status === 200 });
  // Think time of a user between page loads (the load model, not a wait for the system). Without it 3 VUs send
  // thousands of requests a second from one IP and meet nginx's per-IP rate limit (100 r/s on /api) instead of the app.
  sleep(1);
}
