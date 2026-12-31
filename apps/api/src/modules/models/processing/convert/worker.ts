// Entry of the conversion worker thread (ADR 0005 R29): the CPU work of the CONVERT step runs here, never on the
// app's event loop. Protocol with runner.ts: workerData = SessionOptions; the parent posts {type:'chunk', data} (each
// acknowledged with {type:'ack'}, so at most one chunk waits here) and then {type:'end'}; the worker answers with one
// {type:'result', result}. The parent terminates the thread on timeout or abort; the heap limit is `resourceLimits`.
// Erasable TypeScript only: tests run this file directly with Node's type stripping.
import { parentPort, workerData } from 'node:worker_threads';
import { createSession, type SessionOptions, type SessionResult } from './session.ts';

export type ToWorker = { readonly type: 'chunk'; readonly data: Uint8Array } | { readonly type: 'end' };
export type FromWorker = { readonly type: 'ack' } | { readonly type: 'result'; readonly result: SessionResult };

const port = parentPort;
if (port !== null) {
  const session = createSession(workerData as SessionOptions);
  port.on('message', (message: ToWorker) => {
    if (message.type === 'chunk') {
      session.feed(message.data);
      port.postMessage({ type: 'ack' } satisfies FromWorker);
      return;
    }
    session.finish().then(
      (result) => {
        const transfer = result.kind === 'converted' ? [result.glb.buffer as ArrayBuffer] : [];
        port.postMessage({ type: 'result', result } satisfies FromWorker, transfer);
      },
      (e: unknown) => {
        const detail = e instanceof Error ? e.message : String(e);
        port.postMessage({ type: 'result', result: { kind: 'failed', reason: 'ERROR', detail } } satisfies FromWorker);
      },
    );
  });
}
