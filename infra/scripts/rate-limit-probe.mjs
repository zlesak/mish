// Login rate-limit probe for smoke.sh (W15, threat model T-B5-03). Runs in the Node image on the compose network,
// so every request comes from one peer address, like a classroom behind one NAT address.
//
//   nginx -T | node rate-limit-probe.mjs https://<nginx>:8443 <hostname> <realm>
//
// Reads rate and burst of zone=login from the live configuration on stdin (never from a copy in this file), then:
//   1. waits until the zone has refilled (burst / rate, plus a second);
//   2. sends token requests one after another, each with a different X-Forwarded-For, until the first 429. The first
//      burst + 1 must all pass (under the limit); the first 429 must come no later than the zone allows for the time
//      that passed (1 + burst + rate × elapsed, plus a margin of 2 for timer granularity);
//   3. with the zone just exhausted, fires a volley of 20 concurrent requests at each other spelling of a login
//      endpoint (trailing slash, letter case, the password form post): each must hit the same zone, so nearly all
//      are 429. A spelling the login location does not cover goes to Keycloak unlimited and gets no 429 at all.
// Prints one JSON line. HTTP/2, one connection: the volley arrives within a few milliseconds.
// No connection, or a certificate that does not verify: the error on stderr and exit 3 (probe-error.mjs). Only while no
// request has been answered: a connection the gateway ends later (nginx does after 1000 requests, keepalive_requests,
// which a login limit that never answers 429 reaches) leaves the rest unanswered; `sent` leaves them out and
// `connectionEnded` names the error, and the measurement says the rest.
import http2 from 'node:http2';
import { rootCertificates } from 'node:tls';
import { noConnection } from './probe-error.mjs';

const [base, host, realm = 'mish'] = process.argv.slice(2);
const config = await new Promise((resolve) => {
  let text = '';
  process.stdin.setEncoding('utf8').on('data', (c) => (text += c)).on('end', () => resolve(text));
});

const zone = /limit_req_zone\s+\S+\s+zone=login:\S+\s+rate=(\d+)r\/([sm])\s*;/.exec(config);
const use = /limit_req\s+zone=login(?:\s+burst=(\d+))?(\s+nodelay)?\s*;/.exec(config);
const result = { rate: null, burst: null, nodelay: null, sent: 0, under429: null, first429: null, elapsedMs: null };
if (!zone || !use) {
  console.log(JSON.stringify({ ...result, error: 'zone=login or its limit_req not found in nginx -T' }));
  process.exit(0);
}
const perSecond = Number(zone[1]) / (zone[2] === 'm' ? 60 : 1);
const burst = Number(use[1] ?? 0);
Object.assign(result, { rate: `${zone[1]}r/${zone[2]}`, burst, nodelay: Boolean(use[2]) });

// PROBE_CA = the gateway's certificate (PEM): the connection is verified against it, for <hostname>.
const ca = [...rootCertificates, process.env.PROBE_CA].filter(Boolean);
const client = http2.connect(base, { servername: host, ca });
let answered = false;
const failed = (error) => {
  if (!answered) noConnection(error);
  result.connectionEnded ??= error.code ?? error.name;
};
client.on('error', failed);
let xff = 0;
const post = (path) =>
  new Promise((resolve) => {
    xff += 1;
    const unanswered = (error) => {
      failed(error);
      resolve(0);
    };
    let req;
    try {
      req = client.request({
        ':method': 'POST',
        ':path': path,
        ':authority': host,
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-for': `198.51.${Math.floor(xff / 250) % 250}.${(xff % 250) + 1}`,
      });
    } catch (error) {
      unanswered(error); // the session is closed or destroyed
      return;
    }
    req.end('grant_type=password&client_id=smoke-none&username=nobody&password=x');
    let status = 0;
    req.on('response', (h) => {
      status = h[':status'];
      answered = true;
      req.resume();
      req.on('end', () => resolve(status));
    });
    req.on('error', (error) => (status ? resolve(status) : unanswered(error)));
  });

const token = `/auth/realms/${realm}/protocol/openid-connect/token`;
await new Promise((r) => setTimeout(r, Math.ceil((burst / perSecond) * 1000) + 1000));

const start = performance.now();
const cap = burst + 1 + Math.ceil(perSecond * 30) + 100;
let under429 = 0;
for (let i = 1; i <= cap; i++) {
  const status = await post(token);
  if (status) result.sent += 1; // 0: the connection had ended, nothing was answered
  if (status === 429) {
    if (i <= burst + 1) under429 += 1;
    else {
      result.first429 = i;
      result.elapsedMs = Math.round(performance.now() - start);
      break;
    }
  }
}
result.under429 = under429;
result.allowance = result.elapsedMs === null ? null : 1 + burst + Math.ceil((perSecond * result.elapsedMs) / 1000) + 2;

result.variants = {};
for (const path of [
  `${token}/`,
  `/auth/realms/${realm}/PROTOCOL/openid-connect/TOKEN`,
  `/auth/realms/${realm}/protocol/openid-connect/Token/`,
  `/auth/realms/${realm}/login-actions/authenticate`,
  `/auth/realms/${realm}/LOGIN-ACTIONS/authenticate`,
]) {
  // Exhaust again right before the volley, so the zone is empty whatever the previous volley left.
  for (let i = 0; i < cap && (await post(token)) !== 429; i++);
  const statuses = await Promise.all(Array.from({ length: 20 }, () => post(path)));
  result.variants[path] = statuses.filter((s) => s === 429).length;
}
client.close();
console.log(JSON.stringify(result));
