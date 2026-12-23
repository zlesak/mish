import net from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { ClamdScanner, parseClamdReply, virusScanStep, VirusScanUnavailableError } from '../../src/antivirus/clamd';
import { describeScaling, MAX_GROWTH_4N, measureScaling } from '../../src/testing/scaling';

// A fake clamd speaking INSTREAM (zINSTREAM\0, <u32 length><bytes>…, <u32 0>), so the fail-closed contract is tested
// without the real daemon: only "stream: OK" is clean (T-B4-03, brief W7).
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

type Mode =
  | 'scan' // OK, or FOUND when the stream contains EICAR
  | 'size-limit' // like clamd with StreamMaxLength: past `limit` bytes, error reply and close
  | 'truncated' // closes after the stream without a reply
  | 'partial' // half a reply, then close
  | 'garbage'
  | 'silent' // never answers
  | 'early-ok'; // answers OK before the stream ends (must not count)

const servers: net.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

async function fakeClamd(mode: Mode, limit = 1024): Promise<{ port: number; received: () => number }> {
  let total = 0;
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    let commandRead = false;
    let content = Buffer.alloc(0);
    let done = false;
    socket.on('error', () => undefined);
    socket.on('data', (d: Buffer) => {
      if (done) return;
      buf = Buffer.concat([buf, d]);
      if (!commandRead) {
        const nul = buf.indexOf(0);
        if (nul < 0) return;
        expect(buf.subarray(0, nul).toString()).toBe('zINSTREAM');
        buf = buf.subarray(nul + 1);
        commandRead = true;
      }
      if (mode === 'early-ok' && buf.length > 0) {
        done = true;
        socket.end('stream: OK\0');
        return;
      }
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len === 0) {
          done = true;
          const reply =
            mode === 'scan'
              ? content.includes(EICAR)
                ? 'stream: Eicar-Test-Signature FOUND\0'
                : 'stream: OK\0'
              : mode === 'partial'
                ? 'stream: O'
                : mode === 'garbage'
                  ? 'UNKNOWN COMMAND\0'
                  : '';
          if (mode === 'silent') return;
          socket.end(reply);
          return;
        }
        if (buf.length < 4 + len) return;
        content = Buffer.concat([content, buf.subarray(4, 4 + len)]);
        total += len;
        buf = buf.subarray(4 + len);
        if (mode === 'size-limit' && content.length > limit) {
          done = true;
          socket.end('INSTREAM size limit exceeded. ERROR\0');
          return;
        }
      }
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { port: (server.address() as net.AddressInfo).port, received: () => total };
}

const scanner = (port: number, timeoutMs = 2_000) =>
  new ClamdScanner({ host: '127.0.0.1', port, timeoutMs, chunkBytes: 256, failuresToOpen: 100 });

describe('clamd VIRUS_SCAN contract (fail-closed)', () => {
  it('a clean file → clean, streamed completely in chunks', async () => {
    const clamd = await fakeClamd('scan');
    const file = Buffer.alloc(5_000, 7);
    expect(await scanner(clamd.port).scan(file)).toEqual({ verdict: 'clean' });
    expect(clamd.received()).toBe(5_000);
  });

  it('EICAR → infected with the signature (also from a stream)', async () => {
    const clamd = await fakeClamd('scan');
    const stream = Readable.from([Buffer.from('prefix '), Buffer.from(EICAR), Buffer.from(' suffix')]);
    expect(await scanner(clamd.port).scan(stream)).toEqual({ verdict: 'infected', signature: 'Eicar-Test-Signature' });
  });

  it('a file over StreamMaxLength ("INSTREAM size limit exceeded") is a size-limit error, never clean', async () => {
    const clamd = await fakeClamd('size-limit', 1024);
    const verdict = await scanner(clamd.port).scan(Buffer.alloc(200_000, 1));
    expect(verdict).toMatchObject({ verdict: 'error', reason: 'size-limit' });
  });

  it('a connection closed without a reply (truncated) is an error, never clean', async () => {
    const clamd = await fakeClamd('truncated');
    expect(await scanner(clamd.port).scan(Buffer.from('abc'))).toMatchObject({
      verdict: 'error',
      reason: 'unavailable',
    });
  });

  it('half a reply ("stream: O") is not OK', async () => {
    const clamd = await fakeClamd('partial');
    expect(await scanner(clamd.port).scan(Buffer.from('abc'))).toMatchObject({ verdict: 'error', reason: 'protocol' });
  });

  it('an unknown reply is not OK', async () => {
    const clamd = await fakeClamd('garbage');
    expect(await scanner(clamd.port).scan(Buffer.from('abc'))).toMatchObject({ verdict: 'error', reason: 'protocol' });
  });

  it('"OK" before the end of the stream covers only part of the file: not clean', async () => {
    const clamd = await fakeClamd('early-ok');
    // The rest of the file is still on its way when the reply comes.
    async function* slowFile() {
      yield Buffer.alloc(100, 1);
      await new Promise((r) => setTimeout(r, 100));
      yield Buffer.alloc(100, 2);
    }
    expect(await scanner(clamd.port).scan(Readable.from(slowFile()))).toMatchObject({ verdict: 'error' });
  });

  it('a clamd that never answers times out (AS-07) → unavailable', async () => {
    const clamd = await fakeClamd('silent');
    expect(await scanner(clamd.port, 200).scan(Buffer.from('abc'))).toMatchObject({
      verdict: 'error',
      reason: 'unavailable',
    });
  });

  it('nothing listening → unavailable; after repeated failures the circuit opens and fails fast', async () => {
    const closed = await fakeClamd('scan');
    const port = closed.port;
    await new Promise((r) => servers.pop()!.close(r));
    const s = new ClamdScanner({ host: '127.0.0.1', port, timeoutMs: 500, failuresToOpen: 2, halfOpenAfterMs: 60_000 });
    expect(await s.scan(Buffer.from('a'))).toMatchObject({ verdict: 'error', reason: 'unavailable' });
    expect(await s.scan(Buffer.from('a'))).toMatchObject({ verdict: 'error', reason: 'unavailable' });
    expect(await s.scan(Buffer.from('a'))).toMatchObject({ verdict: 'error', detail: 'circuit-open' });
  });

  it.each([
    ['stream: OK\0', 'clean'],
    ['stream: OK', 'clean'],
    ['stream: Win.Test.EICAR_HDB-1 FOUND\0', 'infected'],
    ['INSTREAM size limit exceeded. ERROR\0', 'error'],
    ['stream: OK EXTRA\0', 'error'],
    ['OK\0', 'error'],
    ['', 'error'],
    ['stream: lstat() failed: No such file. ERROR\0', 'error'],
    // AlertExceedsMax: clamd names a file over its limits as a heuristic "signature" → size-limit, not infected.
    ['stream: Heuristics.Limits.Exceeded.MaxFileSize FOUND\0', 'error'],
  ])('parseClamdReply(%j) → %s', (reply, verdict) => {
    expect(parseClamdReply(reply).verdict).toBe(verdict);
  });
});

describe('virusScanStep', () => {
  it('clean passes, infected and size-limit reject the file, unavailable throws for a retry', async () => {
    const fixed = (v: Awaited<ReturnType<ClamdScanner['scan']>>) => ({ scan: async () => v });
    expect(await virusScanStep(fixed({ verdict: 'clean' }), Buffer.from(''))).toEqual({ clean: true });
    expect(await virusScanStep(fixed({ verdict: 'infected', signature: 'X' }), Buffer.from(''))).toMatchObject({
      clean: false,
    });
    expect(
      await virusScanStep(fixed({ verdict: 'error', reason: 'size-limit', detail: '' }), Buffer.from('')),
    ).toMatchObject({ clean: false, verdict: { reason: 'size-limit' } });
    await expect(
      virusScanStep(fixed({ verdict: 'error', reason: 'unavailable', detail: 'down' }), Buffer.from('')),
    ).rejects.toBeInstanceOf(VirusScanUnavailableError);
    await expect(
      virusScanStep(fixed({ verdict: 'error', reason: 'protocol', detail: '?' }), Buffer.from('')),
    ).rejects.toBeInstanceOf(VirusScanUnavailableError);
  });
});

/** A raw server that answers whatever `onData` writes (DEVCR probes). */
async function rawClamd(onData: (socket: net.Socket, received: Buffer) => void): Promise<number> {
  const server = net.createServer((socket) => {
    let received = Buffer.alloc(0);
    socket.on('error', () => undefined);
    socket.on('data', (d: Buffer) => {
      received = Buffer.concat([received, d]);
      onData(socket, received);
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return (server.address() as net.AddressInfo).port;
}

describe('replies without the NUL terminator (DEVCR M1)', () => {
  it('P-AV1: "stream: OK" without NUL before the stream ends, then close → not clean', async () => {
    let answered = false;
    const port = await rawClamd((socket) => {
      if (answered) return;
      answered = true;
      socket.end('stream: OK');
    });
    const verdict = await scanner(port).scan(Buffer.alloc(5 * 1024 * 1024, 7));
    expect(verdict.verdict).toBe('error');
  });

  it('P-AV2: whole stream sent, reply "stream: OK" without NUL (truncated z-reply) → protocol error, not clean', async () => {
    const port = await rawClamd((socket, received) => {
      if (received.subarray(received.length - 4).equals(Buffer.alloc(4))) socket.end('stream: OK');
    });
    expect(await scanner(port).scan(Buffer.from('hello'))).toMatchObject({ verdict: 'error', reason: 'protocol' });
  });

  it('P-AV3: virusScanStep on the P-AV1 server never says clean (throws for a retry)', async () => {
    let answered = false;
    const port = await rawClamd((socket) => {
      if (answered) return;
      answered = true;
      socket.end('stream: OK');
    });
    await expect(virusScanStep(scanner(port), Buffer.alloc(5 * 1024 * 1024, 7))).rejects.toBeInstanceOf(
      VirusScanUnavailableError,
    );
  });

  it('AlertExceedsMax heuristic → size-limit (the file is rejected, never retried)', () => {
    expect(parseClamdReply('stream: Heuristics.Limits.Exceeded.MaxScanSize FOUND\0')).toMatchObject({
      verdict: 'error',
      reason: 'size-limit',
    });
  });
});

describe('parseClamdReply: the cost of a reply', () => {
  it('grows linearly with a run of NUL bytes that does not end the reply', () => {
    const scaling = measureScaling((n) => parseClamdReply(`stream: ${'\0'.repeat(n)}x`), 4_000);
    expect(scaling.growth, describeScaling('NUL run', 4_000, scaling)).toBeLessThan(MAX_GROWTH_4N);
  });

  it('drops the trailing NULs only, and stays not clean for anything else', () => {
    expect(parseClamdReply('stream: OK\0\0\0').verdict).toBe('clean');
    expect(parseClamdReply('stream: OK\0x').verdict).toBe('error');
    expect(parseClamdReply('\0\0').verdict).toBe('error');
  });
});
