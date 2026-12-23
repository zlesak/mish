import net from 'node:net';
import type { Readable } from 'node:stream';
import {
  BrokenCircuitError,
  ClientError,
  createBreakerPolicy,
  TaskCancelledError,
  type BreakerPolicy,
} from '../resilience/resilience';

/**
 * Antivirus step `VIRUS_SCAN` of the model-processing operation (ADR 0001, D3, T-B4-01..03): the job streams the file to
 * clamd directly (INSTREAM). The contract is fail-closed: only clamd's exact `stream: OK` is clean. A signature is
 * infected; everything else — "INSTREAM size limit exceeded", a truncated or garbled reply, a dropped connection, a
 * timeout, an open circuit — is an error and the file is never used (clamd in infra runs StreamMaxLength 160M +
 * AlertExceedsMax). The real upload flow comes with the models module (M2); this is the step and its contract.
 */
export type ScanVerdict =
  | { readonly verdict: 'clean' }
  | { readonly verdict: 'infected'; readonly signature: string }
  | {
      readonly verdict: 'error';
      /**
       * `size-limit`: the file is over clamd's limit — permanent, never retried, never clean.
       * `unavailable`: clamd down, slow or circuit open — retry later (the job's backoff), the file waits unused.
       * `protocol`: a reply that is not a verdict — treated like unavailable, but logged as a bug.
       */
      readonly reason: 'size-limit' | 'unavailable' | 'protocol';
      readonly detail: string;
    };

export interface VirusScanner {
  scan(content: Readable | Buffer, signal?: AbortSignal): Promise<ScanVerdict>;
}

export interface ClamdOptions {
  readonly host: string;
  readonly port: number;
  /** A whole scan (150 MB over the internal network plus clamd's work), milliseconds. */
  readonly timeoutMs?: number;
  /** Chunk size of INSTREAM (clamd's StreamMaxLength counts their sum). */
  readonly chunkBytes?: number;
  readonly failuresToOpen?: number;
  readonly halfOpenAfterMs?: number;
}

const OK = /^stream: OK$/;
const FOUND = /^stream: (.+) FOUND$/;
const SIZE_LIMIT = /size limit exceeded/i;
const LIMITS_EXCEEDED = /^Heuristics\.Limits\.Exceeded(\.|$)/;

/** Without the NULs that end a z-reply; a loop, because `/\0+$/` takes quadratic time on a run that is not at the end. */
function withoutTrailingNul(reply: string): string {
  let end = reply.length;
  while (end > 0 && reply[end - 1] === '\0') end -= 1;
  return reply.slice(0, end);
}

/** Maps clamd's reply (without the trailing NUL) to a verdict. Anything unrecognised is NOT clean. */
export function parseClamdReply(reply: string): ScanVerdict {
  const line = withoutTrailingNul(reply).trim();
  if (OK.test(line)) return { verdict: 'clean' };
  const found = FOUND.exec(line);
  // AlertExceedsMax (infra clamd.conf): clamd reports a file over its scan limits as a heuristic "signature". The file
  // is rejected either way; size-limit tells the module why (M2 error code).
  if (found?.[1] !== undefined && LIMITS_EXCEEDED.test(found[1]))
    return { verdict: 'error', reason: 'size-limit', detail: line };
  if (found?.[1] !== undefined) return { verdict: 'infected', signature: found[1] };
  if (SIZE_LIMIT.test(line)) return { verdict: 'error', reason: 'size-limit', detail: line };
  return { verdict: 'error', reason: 'protocol', detail: line === '' ? 'empty reply' : line };
}

/** clamd over TCP (INSTREAM) with a timeout and a circuit breaker (AS-07). */
export class ClamdScanner implements VirusScanner {
  private readonly policy: BreakerPolicy;
  private readonly chunkBytes: number;

  constructor(private readonly options: ClamdOptions) {
    this.chunkBytes = options.chunkBytes ?? 64 * 1024;
    this.policy = createBreakerPolicy({
      timeoutMs: options.timeoutMs ?? 120_000,
      failuresToOpen: options.failuresToOpen ?? 3,
      halfOpenAfterMs: options.halfOpenAfterMs ?? 30_000,
    });
  }

  async scan(content: Readable | Buffer, signal?: AbortSignal): Promise<ScanVerdict> {
    try {
      const reply = await this.policy.execute((timeoutSignal) =>
        this.instream(content, signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal])),
      );
      return parseClamdReply(reply);
    } catch (e) {
      if (e instanceof TruncatedReplyError) {
        return { verdict: 'error', reason: 'protocol', detail: `reply without NUL terminator: ${e.reply.trim()}` };
      }
      if (e instanceof ReplyError) {
        const verdict = parseClamdReply(e.reply);
        // A verdict before clamd saw the end of the stream covers only part of the file: never clean.
        return verdict.verdict === 'clean'
          ? { verdict: 'error', reason: 'protocol', detail: 'OK before the end of the stream' }
          : verdict;
      }
      const detail =
        e instanceof BrokenCircuitError
          ? 'circuit-open'
          : e instanceof TaskCancelledError
            ? 'timeout'
            : e instanceof Error
              ? `${e.name}: ${e.message}`
              : String(e);
      return { verdict: 'error', reason: 'unavailable', detail };
    }
  }

  private instream(content: Readable | Buffer, signal: AbortSignal): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const socket = net.connect({ host: this.options.host, port: this.options.port });
      const received: Buffer[] = [];
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        socket.destroy();
        fn();
      };
      const onAbort = () => finish(() => reject(signal.reason instanceof Error ? signal.reason : new Error('aborted')));
      signal.addEventListener('abort', onAbort, { once: true });

      socket.on('data', (d: Buffer) => {
        received.push(d);
        // z-commands end the reply with NUL; clamd may answer early (size limit) while we still send.
        if (d.includes(0)) {
          const reply = Buffer.concat(received).toString('utf8');
          finish(() => (writing ? reject(new ReplyError(reply)) : resolve(reply)));
        }
      });
      socket.on('end', () => {
        const reply = Buffer.concat(received).toString('utf8');
        // Closed without a complete reply: truncated, never clean. A complete z-reply ends with NUL (handled in 'data'),
        // so reaching here with text means the reply was cut off, or it came before the end of our stream (DEVCR M1).
        finish(() =>
          reply === ''
            ? reject(new Error('connection closed without a reply'))
            : writing
              ? reject(new ReplyError(reply))
              : reject(new TruncatedReplyError(reply)),
        );
      });
      socket.on('error', (e) => {
        const reply = Buffer.concat(received).toString('utf8');
        finish(() => (reply !== '' ? reject(new ReplyError(reply)) : reject(e)));
      });

      let writing = true;
      socket.once('connect', () => {
        void (async () => {
          try {
            socket.write('zINSTREAM\0');
            for await (const chunk of chunks(content, this.chunkBytes)) {
              if (settled) return;
              const header = Buffer.alloc(4);
              header.writeUInt32BE(chunk.length, 0);
              if (!socket.write(Buffer.concat([header, chunk]))) {
                await new Promise<void>((r) => {
                  socket.once('drain', r);
                  socket.once('close', r);
                });
              }
            }
            if (settled) return;
            socket.write(Buffer.alloc(4)); // zero-length chunk ends the stream
            writing = false;
          } catch (e) {
            finish(() => reject(e));
          }
        })();
      });
    });
  }
}

/**
 * A reply that arrived while the stream was still being sent (clamd stops reading at its size limit). clamd answered,
 * so it is up: a ClientError does not count towards opening the circuit.
 */
class ReplyError extends ClientError {
  constructor(readonly reply: string) {
    super(`clamd replied early: ${withoutTrailingNul(reply)}`);
    this.name = 'ReplyError';
  }
}

/** A reply that ended without the z-protocol NUL terminator: cut off, so not a verdict (DEVCR M1). */
class TruncatedReplyError extends ClientError {
  constructor(readonly reply: string) {
    super(`clamd reply without NUL terminator: ${reply}`);
    this.name = 'TruncatedReplyError';
  }
}

async function* chunks(content: Readable | Buffer, size: number): AsyncGenerator<Buffer> {
  if (Buffer.isBuffer(content)) {
    for (let i = 0; i < content.length; i += size) yield content.subarray(i, i + size);
    return;
  }
  for await (const piece of content) {
    const buf = Buffer.isBuffer(piece) ? piece : Buffer.from(piece as string);
    for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size);
  }
}

/** The scan could not be done now (clamd down, slow, circuit open, odd reply): retry the job later, keep the file unused. */
export class VirusScanUnavailableError extends Error {
  constructor(readonly detail: string) {
    super(`virus scan unavailable: ${detail}`);
    this.name = 'VirusScanUnavailableError';
  }
}

/**
 * The VIRUS_SCAN step as a job uses it: `clean`, or a final rejection of the file (`infected`, `size-limit`) for the
 * operation to fail with; a scan that could not be done throws VirusScanUnavailableError so the queue retries with
 * backoff and, in the end, dead-letters (T-B4-02 fail-closed). There is no path where an error becomes clean.
 */
export async function virusScanStep(
  scanner: VirusScanner,
  content: Readable | Buffer,
  signal?: AbortSignal,
): Promise<
  { readonly clean: true } | { readonly clean: false; readonly verdict: Exclude<ScanVerdict, { verdict: 'clean' }> }
> {
  const verdict = await scanner.scan(content, signal);
  if (verdict.verdict === 'clean') return { clean: true };
  if (verdict.verdict === 'error' && verdict.reason !== 'size-limit')
    throw new VirusScanUnavailableError(verdict.detail);
  return { clean: false, verdict };
}
