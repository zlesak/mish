// One run of the authorization sweep on the stack: sources → fixture → cells → requests (client.ts, ≤ 10 r/s) → the
// verdicts the spec asserts (specs/authz-sweep.spec.ts). Each verdict lists its problems as readable lines; the whole
// run (cells, answers, timings) is written to a JSON report for the CI artifact.
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  chapterIdsIn,
  comparePairs,
  heatmapProblems,
  overviewProblems,
  reachProblems,
  studyImpactProblems,
  type ChapterRefs,
  type PairedCell,
} from './body-oracles';
import { generateCells, IDENTITIES, type SweepCell } from './cells';
import { pool, SweepClient, type SweepResponse } from './client';
import { crossCheck, loadContracts, loadMatrix } from './contracts';
import { buildFixture, SYNTHETIC_IDENTITIES } from './fixture';
import { missingRows } from './matrix';
import type { CellRequest } from './cells';
import type { IdentityName } from './oracle';

export const RATE = 10;
const CONCURRENCY = 4;

export interface Verdict {
  readonly checked: number;
  readonly problems: readonly string[];
}

export interface SweepRun {
  readonly cells: number;
  readonly skipped: number;
  readonly requests: number;
  readonly retried429: number;
  readonly seconds: {
    readonly fixture: number;
    readonly cells: number;
    readonly bodies: number;
    readonly total: number;
  };
  readonly status: Verdict;
  readonly checkOrder: Verdict;
  readonly modes: Verdict;
  readonly filters: Verdict;
  readonly d7: Verdict;
  readonly same: Verdict;
  readonly derived: Verdict;
  readonly thresholds: Verdict;
}

interface Answered {
  readonly cell: SweepCell;
  readonly response: SweepResponse;
}

const problemCode = (body: string): string | null => {
  try {
    return (JSON.parse(body) as { code?: string }).code ?? null;
  } catch {
    return null;
  }
};

/** A mismatch line of a cell, or null when the answer is the expected one. */
export function mismatch({ cell, response }: Answered): string | null {
  const { status, alt, code } = cell.expect;
  const statusOk = response.status === status || (alt !== undefined && response.status === alt);
  const codeOk = !code || response.status !== status || problemCode(response.body) === code;
  if (statusOk && codeOk) return null;
  const want = `${status}${alt !== undefined ? `|${alt}` : ''}${code ? ` ${code}` : ''}`;
  const got = `${response.status} ${problemCode(response.body) ?? ''}`.trim();
  return [
    cell.operationId,
    cell.identity,
    cell.cls,
    cell.dimension || cell.probe,
    `expected ${want}`,
    `got ${got}`,
    cell.why,
    `${cell.request.method} ${cell.request.url}`,
    response.body.slice(0, 160).replace(/\s+/g, ' '),
  ].join(' | ');
}

function verdict(answered: readonly Answered[], select: (c: SweepCell) => boolean): Verdict {
  const chosen = answered.filter((a) => select(a.cell));
  return { checked: chosen.length, problems: chosen.flatMap((a) => mismatch(a) ?? []) };
}

const paired = (answered: readonly Answered[], pick: (c: SweepCell) => SweepCell['d7']): PairedCell[] =>
  answered.flatMap(({ cell, response }) => {
    const p = pick(cell);
    return p
      ? [
          {
            id: cell.id,
            label: `${cell.cls}${cell.dimension ? ` ${cell.dimension}` : ''}`,
            key: p.key,
            reference: p.reference,
            response,
          },
        ]
      : [];
  });

export async function runSweep(reportDir: string): Promise<SweepRun> {
  const started = Date.now();
  const matrix = loadMatrix();
  const operations = loadContracts();
  const problems = crossCheck(matrix, operations);
  const rows = missingRows(operations);
  if (problems.length > 0 || rows.withoutRow.length > 0 || rows.stale.length > 0)
    throw new Error(`sources disagree: ${[...problems, ...rows.withoutRow, ...rows.stale].join('; ')}`);

  const { fixture, bodies } = await buildFixture();
  const fixtureDone = Date.now();
  const { cells, skipped } = generateCells(matrix, operations, fixture);

  const client = await SweepClient.create(RATE, SYNTHETIC_IDENTITIES);
  let requests = 0;
  const send = async (identity: IdentityName, request: CellRequest): Promise<SweepResponse> => {
    requests++;
    try {
      return await client.send(identity, request);
    } catch (error) {
      return { status: 0, headers: {}, body: String((error as Error).message), ms: 0, retries: 0 };
    }
  };
  try {
    const answered: Answered[] = await pool(cells, CONCURRENCY, async (cell) => ({
      cell,
      response: await send(cell.identity, cell.request),
    }));
    const cellsDone = Date.now();

    // ---- derived views: chapter ids returned anywhere ⊆ chapters the identity reads through getChapter
    const readable = new Map<string, number>(); // `${identity}|${chapterId}` → getChapter status
    for (const { cell, response } of answered)
      if (cell.operationId === 'getChapter' && cell.dimension === '')
        readable.set(`${cell.identity}|${cell.request.url.split('/').pop()}`, response.status);
    // Each view is an operation of the matrix: its expected status is the base cell's (listings 200 for every signed-in
    // identity, a course or an access-grant listing as the oracle decides), so a view that must answer fails the run on
    // any other status instead of being skipped. Page sizes are the contracts' maxima.
    interface View {
      readonly url: string;
      readonly refs: ChapterRefs;
      readonly operationId: string;
      readonly cls: string;
    }
    const views: View[] = [
      {
        url: `/api/search/chapters?q=${fixture.params.searchTerm}`,
        refs: 'array.id',
        operationId: 'searchChapters',
        cls: 'none',
      },
      { url: '/api/chapters?size=100', refs: 'elements.id', operationId: 'listChapters', cls: 'none' },
      {
        url: '/api/chapters/reading-progress?size=20',
        refs: 'elements.chapter.id',
        operationId: 'listChapterReadingProgress',
        cls: 'none',
      },
      { url: '/api/quizzes?size=100', refs: 'elements.chapterId', operationId: 'listQuizzes', cls: 'none' },
      { url: '/api/courses?size=100', refs: 'courses', operationId: 'listCourses', cls: 'none' },
      { url: '/api/courses?visible=true&size=100', refs: 'courses', operationId: 'listCourses', cls: 'none' },
      { url: '/api/courses?mine=true&size=100', refs: 'courses', operationId: 'listCourses', cls: 'none' },
      ...(fixture.objects.course ?? [])
        .filter((c) => !c.missing && !c.malformed)
        .map((c) => ({
          url: `/api/courses/${c.id}`,
          refs: 'course' as const,
          operationId: 'getCourse',
          cls: `course:${c.cls}`,
        })),
      ...(fixture.objects.chapter ?? [])
        .filter((c) => !c.missing && !c.malformed)
        .map((c) => ({
          url: `/api/chapters/${c.id}/access-grants`,
          refs: 'array.chapterId' as const,
          operationId: 'listChapterAccessGrants',
          cls: `chapter:${c.cls}`,
        })),
    ];
    const baseCell = new Map(
      cells.filter((c) => c.dimension === '').map((c) => [`${c.operationId}|${c.identity}|${c.cls}`, c]),
    );
    const derivedProblems: string[] = [];
    let derivedChecked = 0;
    const listed = new Map<string, Set<string>>(); // `${identity}|${url}` → chapter ids
    for (const identity of IDENTITIES.filter((i) => i !== 'anonymous')) {
      for (const view of views) {
        const base = baseCell.get(`${view.operationId}|${identity}|${view.cls}`);
        if (!base)
          throw new Error(`derived view ${view.url}: no base cell ${view.operationId} ${identity} ${view.cls}`);
        const { status, alt } = base.expect;
        const want = status === 200 || alt === 200;
        const response = await send(identity, { method: 'GET', url: view.url, idempotencyKey: false });
        derivedChecked++;
        if (response.status !== status && response.status !== alt) {
          derivedProblems.push(
            `${identity}: ${view.url} answered ${response.status}, ${view.operationId} expects ${status}${alt ? `|${alt}` : ''} (${base.why})`,
          );
          continue;
        }
        if (!want || response.status !== 200) continue;
        const ids = new Set(chapterIdsIn(response.body, view.refs));
        listed.set(`${identity}|${view.url}`, ids);
        for (const id of ids) {
          const key = `${identity}|${id}`;
          if (!readable.has(key))
            readable.set(
              key,
              (await send(identity, { method: 'GET', url: `/api/chapters/${id}`, idempotencyKey: false })).status,
            );
          if (readable.get(key) !== 200)
            derivedProblems.push(
              `${identity}: ${view.url} returns chapter ${id}, getChapter answers ${readable.get(key)}`,
            );
        }
      }
    }
    // The fixture's reading progress: a readable chapter must be listed, one that lost its grant must not (the view
    // is then shown to fail on both sides, not only pass on an empty list).
    for (const { identity, chapterId, listed: expected } of bodies.readingProgress) {
      derivedChecked++;
      const ids = listed.get(`${identity}|/api/chapters/reading-progress?size=20`);
      if (!ids) derivedProblems.push(`${identity}: reading progress not listed`);
      else if (ids.has(chapterId) !== expected)
        derivedProblems.push(
          `${identity}: reading progress ${expected ? 'misses' : 'lists'} chapter ${chapterId} (${expected ? 'readable' : 'grant removed'})`,
        );
    }

    // ---- k ≥ 5 aggregates, as the owner and as the administrator
    const thresholdProblems: string[] = [];
    let thresholdChecked = 0;
    const aggregate = async (url: string, label: string, check: (body: string) => string[]) => {
      for (const identity of ['alice', 'carol'] as const) {
        thresholdChecked++;
        const response = await send(identity, { method: 'GET', url, idempotencyKey: false });
        if (response.status !== 200) {
          thresholdProblems.push(`${identity} ${label}: ${url} answered ${response.status}`);
          continue;
        }
        thresholdProblems.push(...check(response.body).map((p) => `${identity} ${label}: ${p}`));
      }
    };
    await aggregate(bodies.heatmap.url, 'selection heatmap', (b) => heatmapProblems(b, bodies.heatmap.expected));
    for (const r of bodies.reach) await aggregate(r.url, `reach (${r.label})`, (b) => reachProblems(b, r.expected));
    for (const s of bodies.studyImpact)
      await aggregate(s.url, `study impact (${s.label})`, (b) => studyImpactProblems(b, s.visible));
    for (const o of bodies.overview)
      await aggregate(o.url, `results overview (${o.label})`, (b) => overviewProblems(b, o.detail));
    const bodiesDone = Date.now();

    const base = (c: SweepCell) => c.dimension === '' || c.dimension === 'quizId';
    const run: SweepRun = {
      cells: cells.length,
      skipped: skipped.length,
      requests,
      retried429: answered.reduce((n, a) => n + a.response.retries, 0),
      seconds: {
        fixture: Math.round((fixtureDone - started) / 1000),
        cells: Math.round((cellsDone - fixtureDone) / 1000),
        bodies: Math.round((bodiesDone - cellsDone) / 1000),
        total: Math.round((bodiesDone - started) / 1000),
      },
      status: verdict(answered, (c) => base(c) && c.probe !== 'invalid-body' && c.probe !== 'missing-version'),
      checkOrder: verdict(answered, (c) => base(c) && (c.probe === 'invalid-body' || c.probe === 'missing-version')),
      modes: verdict(answered, (c) => c.probe === 'mode' || c.probe === 'grant-target'),
      filters: verdict(answered, (c) => c.probe === 'filter'),
      d7: (() => {
        const r = comparePairs(
          paired(answered, (c) => c.d7),
          true,
        );
        return { checked: r.pairs, problems: r.problems };
      })(),
      same: (() => {
        const r = comparePairs(
          paired(answered, (c) => c.same),
          false,
        );
        return { checked: r.pairs, problems: r.problems };
      })(),
      derived: { checked: derivedChecked, problems: derivedProblems },
      thresholds: { checked: thresholdChecked, problems: thresholdProblems },
    };
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(
      path.join(reportDir, 'authz-sweep.json'),
      `${JSON.stringify(
        {
          summary: run,
          skipped,
          cells: answered.map(({ cell, response }) => ({
            id: cell.id,
            op: cell.operationId,
            identity: cell.identity,
            cls: cell.cls,
            dimension: cell.dimension,
            probe: cell.probe,
            request: `${cell.request.method} ${cell.request.url}`,
            expect: cell.expect,
            status: response.status,
            code: problemCode(response.body),
            ok: mismatch({ cell, response }) === null,
            why: cell.why,
          })),
        },
        null,
        1,
      )}\n`,
    );
    return run;
  } finally {
    await client.dispose();
  }
}
