// The research export on a deployed stack (AN-9, ADR 0008 R80; AN-060…AN-063), API only (no UI in phase 3): carol (the
// administrator) starts an export of the last month, follows the operation and downloads NDJSON xAPI 1.0.3; alice
// (teacher) and bart (student) get 403 for both routes. Two exports of the same period share no actor name and no
// statement id (AN-061, AN-062). "Another admin gets 403" needs a second admin persona the realm does not have: it is
// covered by the integration test (apps/api/tests/modules/analytics/export/export.test.ts).
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs, settle } from '../lib/api';

interface ExportOperation {
  id: string;
  state: string;
  kind: string;
  result?: { statementCount: number; expiresAt: string } | null;
  resource?: { type?: string; location?: string } | null;
}
interface Line {
  id: string;
  version: string;
  actor: { objectType: string; account: Record<string, string> };
  verb: { id: string };
  timestamp: string;
}

/**
 * Structural check of every line in one pass, without an `expect` per line (on a stack with a large volume thousands
 * of `expect` calls in two exports ran past the test timeout): returns the first few lines that break a rule.
 */
function badLines(lines: readonly Line[]): string[] {
  const bad: string[] = [];
  for (const [i, line] of lines.entries()) {
    const keys = Object.keys(line.actor?.account ?? {}).sort();
    const ok =
      line.version === '1.0.3' &&
      line.actor?.objectType === 'Agent' &&
      keys.length === 2 &&
      keys[0] === 'homePage' &&
      keys[1] === 'name' &&
      /^http:\/\/adlnet\.gov\/expapi\/verbs\//.test(line.verb?.id ?? '') &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/.test(line.timestamp ?? '');
    if (!ok && bad.push(`line ${i + 1}: ${JSON.stringify(line).slice(0, 300)}`) >= 5) break;
  }
  return bad;
}

const now = new Date();
const PERIOD = { from: new Date(now.getTime() - 30 * 24 * 3600_000).toISOString(), to: now.toISOString() };

test.describe('research export through the API on the stack (AN-9)', { tag: ['@analytics', '@stack'] }, () => {
  let carol: APIRequestContext;
  let alice: APIRequestContext;
  let bart: APIRequestContext;

  test.beforeAll(async () => {
    [carol, alice, bart] = await Promise.all([apiAs('carol'), apiAs('alice'), apiAs('bart')]);
  });
  test.afterAll(async () => {
    await Promise.all([carol?.dispose(), alice?.dispose(), bart?.dispose()]);
  });

  async function exportOnce(): Promise<{ op: ExportOperation; lines: Line[] }> {
    const started = await carol.post('/api/analytics/exports', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: PERIOD,
    });
    expect(started.status(), await started.text()).toBe(202);
    const op = (await settle(
      carol,
      (await started.json()) as Parameters<typeof settle>[1],
    )) as unknown as ExportOperation;
    expect(op.kind).toBe('analytics-export');
    expect(op.resource?.location).toBe(`/api/analytics/exports/${op.id}/file`);
    const file = await carol.get(op.resource!.location!);
    expect(file.status(), await file.text()).toBe(200);
    expect(file.headers()['content-type']).toMatch(/^application\/x-ndjson/);
    expect(file.headers()['cache-control']).toBe('no-store');
    expect(file.headers()['content-disposition']).toMatch(
      /^attachment; filename="mish-xapi-\d{4}-\d{2}-\d{2}\.ndjson"$/,
    );
    const lines = (await file.text())
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as Line);
    expect(lines).toHaveLength(op.result!.statementCount);
    return { op, lines };
  }

  test('AN-060/063: only the admin exports and downloads; the file is NDJSON xAPI 1.0.3 with account actors only', async () => {
    // Two exports of a month of whatever the stack holds: generating and downloading them is the slow part.
    test.slow();
    for (const api of [alice, bart]) {
      const res = await api.post('/api/analytics/exports', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: PERIOD,
      });
      expect(res.status()).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe('ROLE_REQUIRED');
    }
    const first = await exportOnce();
    for (const api of [alice, bart]) expect((await api.get(first.op.resource!.location!)).status()).toBe(403);
    // Every line of the file, one pass, one assertion (version, account-only actor, ADL verb, hour timestamp).
    expect(badLines(first.lines)).toEqual([]);

    // AN-061/062: another export of the same period – no shared pseudonym, no shared id.
    const second = await exportOnce();
    const names = new Set(first.lines.map((l) => l.actor.account['name']));
    const ids = new Set(first.lines.map((l) => l.id));
    expect(badLines(second.lines)).toEqual([]);
    expect(second.lines.filter((l) => names.has(l.actor.account['name'])).length).toBe(0);
    expect(second.lines.filter((l) => ids.has(l.id)).length).toBe(0);
  });
});
