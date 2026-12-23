// Upload at the size limit (run by hand) (M2-14, docs/nfr.md "Nahrání modelu" and "Velikost modelu"): one 150 MB OBJ
// through nginx → the staging area → the file-check operation (size, type by content, antivirus in clamd). Measures
// the upload and the check separately and fails when the check does not succeed, or when upload + check take longer
// than the nfr.md target (60 s, "k potvrzení"; k6 with thresholds is M3 #130). The file is synthetic and generated in
// memory: no real model, nothing written to disk. Runbook: docs/runbooks/e2e.md ("Noční test nahrání 150 MB").
//
//   NODE_EXTRA_CA_CERTS=<state folder>/ca.pem node perf/upload-150mb.ts [--base-url https://localhost:9543]
//                     [--user alice] [--limit-s 60]    ca.pem: see scripts/seed/seed.ts
//
// Exit codes: 0 within the limit; 1 failed or over the limit; 2 usage; 3 the sign-in, the first request, got no answer: no
// connection, or a certificate that does not verify (nothing was measured), as the probes in infra/scripts.
import { parseArgs } from 'node:util';
import { certificateHint, SeedApi } from '../scripts/seed/api.ts';
import { testRealmPassword } from '../scripts/seed/seed.ts';

/** 150 MB (nfr.md: 150 MB per file, the old system's `max-file-size=150MB`), a little under for multipart overhead. */
export const SIZE = 150 * 1000 * 1000;

/**
 * A valid OBJ of exactly `size` bytes: a header, one block of 1000 vertex lines repeated, a face and a comment line
 * that pads to the size. Built from buffers, so the 150 MB file costs about its own size in memory.
 */
export function largeObj(size: number): Buffer {
  const head = Buffer.from('# MISH nightly: synthetic OBJ at the upload limit\no velky\n', 'utf8');
  const tail = Buffer.from('f 1 2 3\n', 'utf8');
  const block = Buffer.from(
    Array.from({ length: 1000 }, (_, i) => `v ${(i / 1000).toFixed(5)} ${((i * 7) % 1000) / 1000} 0.00000\n`).join(''),
    'utf8',
  );
  const room = size - head.length - tail.length - 3; // a padding comment line is at least "#\n" plus one byte
  if (room < 0) throw new Error(`largeObj: ${size} bytes is too small`);
  const blocks = Math.floor(room / block.length);
  const parts = [head, ...Array.from({ length: blocks }, () => block)];
  const used = head.length + blocks * block.length + tail.length;
  parts.push(Buffer.from(`#${'x'.repeat(size - used - 2)}\n`, 'utf8'), tail);
  const bytes = Buffer.concat(parts, size);
  if (bytes.length !== size) throw new Error(`largeObj: ${bytes.length} bytes instead of ${size}`);
  return bytes;
}

async function main(): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        'base-url': { type: 'string', default: process.env['SEED_BASE_URL'] ?? 'https://localhost:9543' },
        user: { type: 'string', default: 'alice' },
        'limit-s': { type: 'string', default: '60' },
      },
    }));
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const baseUrl = values['base-url'];
  let api: SeedApi;
  try {
    api = await SeedApi.signIn(baseUrl, values.user, process.env['SEED_PASSWORD'] ?? testRealmPassword(values.user));
  } catch (error) {
    const unreached = noConnection(error);
    if (!unreached) throw error;
    console.error(`upload test failed: ${unreached}`);
    return 3;
  }
  const bytes = largeObj(SIZE);
  const started = Date.now();
  const uploadId = await api.upload({ name: 'velky-model.obj', type: 'model/obj', bytes }, 300_000);
  const seconds = (Date.now() - started) / 1000;
  const limit = Number(values['limit-s']);
  console.info(`150 MB OBJ: upload + file-check ${seconds.toFixed(1)} s (limit ${limit} s), upload ${uploadId}`);
  return seconds < limit ? 0 : 1;
}

/** The line naming why `error`, a `fetch` that got no answer, failed; null for any other error. */
function noConnection(error: unknown): string | null {
  if (!(error instanceof TypeError) || !error.cause) return null;
  const cause = error.cause as Error & { code?: string };
  const code = cause.code ?? cause.name;
  const kind = /CERT|UNABLE_TO/.test(code) ? 'certificate' : 'connection';
  return `${kind} error: ${certificateHint(error) ?? `${code}: ${cause.message}`}`;
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      const reason = noConnection(error) ?? (error instanceof Error ? error.message : String(error));
      console.error(`upload test failed: ${reason}`);
      process.exit(1);
    },
  );
}
