// Streaming probe for smoke.sh (W11): proves the gateway's SSE location with the real nginx template, without the app
// or an operation. Two roles, both run in the Node image on the compose network:
//
//   node sse-probe.mjs serve 3000
//     upstream stand-in. GET /api/operations/<id>/events: text/event-stream, event "first" at once, then 20 s of
//     silence (longer than the app's 15 s heartbeat), then event "second" and the end. It does NOT send
//     X-Accel-Buffering, so only nginx's own `proxy_buffering off` can make "first" arrive early.
//     GET /api/probe.json: 4 KB of JSON (compression of proxied API answers).
//
//   node sse-probe.mjs client https://<nginx> <hostname>
//     PROBE_CA = the gateway's certificate (PEM): the connection is verified against it, for <hostname>.
//     prints one JSON line: {status, contentType, contentEncoding, firstMs, secondMs, events, jsonEncoding}
//     no connection, or a certificate that does not verify: the error on stderr and exit 3 (probe-error.mjs). Only for
//     the first request: after its answer the gateway is reached, and what fails is a failure (exit 1).
import http from 'node:http';
import https from 'node:https';
import { rootCertificates } from 'node:tls';
import { noConnection } from './probe-error.mjs';

const [role, ...args] = process.argv.slice(2);

if (role === 'serve') {
  const port = Number(args[0] ?? 3000);
  http
    .createServer((req, res) => {
      if (/^\/api\/operations\/[^/]+\/events$/.test(req.url ?? '')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write('event: first\ndata: {}\n\n');
        setTimeout(() => {
          res.end('event: second\ndata: {}\n\n');
        }, 20_000);
        return;
      }
      if (req.url === '/api/probe.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items: Array.from({ length: 200 }, (_, i) => ({ id: i, name: `item ${i}` })) }));
        return;
      }
      res.writeHead(404).end();
    })
    .listen(port, () => console.log(`sse-probe listening on ${port}`));
} else if (role === 'client') {
  const [base, host] = args;
  const ca = [...rootCertificates, process.env.PROBE_CA].filter(Boolean);
  const get = (path) =>
    new Promise((resolve, reject) => {
      const req = https.get(
        `${base}${path}`,
        { headers: { Host: host, Accept: 'text/event-stream', 'Accept-Encoding': 'gzip' }, ca, servername: host },
        resolve,
      );
      req.on('error', reject);
    });
  const json = await get('/api/probe.json').catch(noConnection);
  json.resume();
  const start = Date.now();
  const res = await get('/api/operations/op-1/events');
  const result = {
    status: res.statusCode,
    contentType: res.headers['content-type'] ?? null,
    contentEncoding: res.headers['content-encoding'] ?? null,
    jsonEncoding: json.headers['content-encoding'] ?? null,
    firstMs: null,
    secondMs: null,
    events: [],
  };
  let buffer = '';
  res.setEncoding('latin1');
  res.on('data', (chunk) => {
    buffer += chunk;
    for (const match of buffer.matchAll(/event: (\w+)/g)) {
      const name = match[1];
      if (!result.events.includes(name)) {
        result.events.push(name);
        result[`${name}Ms`] = Date.now() - start;
      }
    }
  });
  const done = () => {
    console.log(JSON.stringify(result));
    process.exit(0);
  };
  res.on('end', done);
  res.on('error', done);
  res.on('close', done);
  setTimeout(done, 30_000);
} else {
  console.error('usage: sse-probe.mjs serve <port> | client <base-url> <host>');
  process.exit(2);
}
