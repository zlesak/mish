import type { Db } from 'mongodb';
import { STATEMENTS_COLLECTION } from './statements';

/** Cells per side of the grid over the texture's UV square (R90: 32 × 32, `floor(u·32)`, `floor(v·32)`). */
export const HEATMAP_GRID = 32;
/** AN-067 (ADR 0008 R77, ADR 0009 R90): a cell, and the texture's learner count, only from 5 different learners. */
export const HEATMAP_MIN_LEARNERS = 5;

/**
 * Round 3 (DEVCR-PV-9 MAJOR-1): counts leave only in bands, so one more learner shows only where it crosses a band
 * edge (4 → 5, 9 → 10, 19 → 20, 49 → 50), never as an exact +1.
 */
export const HEATMAP_BANDS = ['5-9', '10-19', '20-49', '50+'] as const;
export type HeatmapBand = (typeof HEATMAP_BANDS)[number];

/** The band of a count of different learners; null under HEATMAP_MIN_LEARNERS. */
export function heatmapBand(n: number): HeatmapBand | null {
  if (n < HEATMAP_MIN_LEARNERS) return null;
  if (n < 10) return '5-9';
  if (n < 20) return '10-19';
  if (n < 50) return '20-49';
  return '50+';
}

/** The time zone of the daily cut-off (the school's day, as the rest of MISH shows dates). */
const CUTOFF_ZONE = 'Europe/Prague';
const pragueDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: CUTOFF_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const pragueWall = new Intl.DateTimeFormat('en-CA', {
  timeZone: CUTOFF_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
/** Prague's offset from UTC at `t`, ms (wall clock read as UTC minus the instant). */
export function pragueOffset(t: number): number {
  const p = Object.fromEntries(pragueWall.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Date.UTC(+p['year']!, +p['month']! - 1, +p['day']!, +p['hour']!, +p['minute']!, +p['second']!) - t;
}

/**
 * Round 3 (DEVCR-PV-9 MAJOR-1): the heatmap counts only picks stored before midnight Europe/Prague of today, so a pick
 * made today shows tomorrow at the earliest, mixed with everyone else's of that day, and polling within a day learns
 * nothing. `lastDay` is the last day counted (a date, nothing finer). The offset at UTC midnight of the date equals the
 * one at Prague's midnight: Europe changes time at 01:00 UTC, after both.
 */
export function heatmapCutoff(now: Date): { before: Date; lastDay: string } {
  const [y, m, d] = pragueDate.format(now).split('-').map(Number) as [number, number, number];
  const utcMidnight = Date.UTC(y, m - 1, d);
  const before = new Date(utcMidnight - pragueOffset(utcMidnight));
  const lastDay = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  return { before, lastDay };
}

export interface HeatmapCell {
  x: number;
  y: number;
  learners: HeatmapBand;
  /**
   * The most frequent area of the texture's mask in the cell. Always null from the server: decoding a mask (a JPG or PNG
   * of up to 8k) per request would need an image decoder in production and ~64 MB of pixels; the owner's browser has the
   * picture and the areas already and names the cell's area there (PV-9 decision, contract "rozhodne PV-9").
   */
  areaId: string | null;
}

export interface ModelSelectionHeatmap {
  modelId: string;
  textureId: string;
  modelVersion: number;
  grid: typeof HEATMAP_GRID;
  lastDay: string;
  learnerCount: HeatmapBand | null;
  cells: HeatmapCell[];
}

export interface HeatmapScope {
  modelId: string;
  textureId: string;
  /** The model's current version: picks of any other version showed another picture (AN-069). */
  modelVersion: number;
  /** The daily cut-off (heatmapCutoff): only picks stored before it count. */
  before: Date;
  /** The last day the cut-off lets in, as the answer reports it. */
  lastDay: string;
}

/**
 * The picks of one texture version in the model detail, as the index `model_area_heatmap` (migration 20261219000000)
 * serves them: `o.t` first (the index is partial on it), then the model, the texture, the version, no quiz (picks in a
 * quiz player never count: the quiz context is planned, round 3) and the server's `stored` before the daily cut-off
 * (`stored`, not the client's `ts`). The learners with an objection are left out (AN-068, ADR 0008 R74).
 */
export function heatmapMatch(
  scope: Pick<HeatmapScope, 'modelId' | 'textureId' | 'modelVersion' | 'before'>,
  excluded: readonly string[],
): Record<string, unknown> {
  return {
    'o.t': 'model-area',
    'o.p': scope.modelId,
    'o.id': scope.textureId,
    'c.modelVersion': scope.modelVersion,
    'c.quizId': null,
    stored: { $lt: scope.before },
    v: 'interacted',
    ...(excluded.length > 0 ? { k: { $nin: [...excluded] } } : {}),
  };
}

/** `floor(x·32)` clamped to 0…31 (`u` = 1 is the last column, R90). */
const cellOf = (path: string) => ({
  $max: [0, { $min: [HEATMAP_GRID - 1, { $floor: { $multiply: [path, HEATMAP_GRID] } }] }],
});

/**
 * Heatmap of area selections (#326, ADR 0009 R90; AN-067…AN-069): where students clicked on one texture of a model, per
 * cell of a 32 × 32 grid over its UV square. A cell is returned only when at least HEATMAP_MIN_LEARNERS DIFFERENT
 * learners clicked in it (one learner clicking ten times is one); the learner count of the whole texture is null below
 * the same threshold (as `ChapterReach`, R91), and then there is no cell either. Only aggregates leave, and only as
 * bands: no pseudonym, no time but the last day counted, no order, no raw UV, no exact count. Cells by band (higher
 * first), then row and column: the order says nothing finer than the bands.
 */
export async function selectionHeatmap(
  db: Db,
  scope: HeatmapScope,
  excluded: readonly string[],
): Promise<ModelSelectionHeatmap> {
  const [facets] = await db
    .collection(STATEMENTS_COLLECTION)
    .aggregate<{ learners: { n: number }[]; cells: { _id: { x: number; y: number }; n: number }[] }>([
      { $match: heatmapMatch(scope, excluded) },
      { $project: { k: 1, u: { $arrayElemAt: ['$r.uv', 0] }, w: { $arrayElemAt: ['$r.uv', 1] } } },
      // A record without a numeric UV (none is written so, AN-045) cannot be placed: left out, never cell 0.
      { $match: { u: { $type: 'number' }, w: { $type: 'number' } } },
      { $project: { k: 1, x: cellOf('$u'), y: cellOf('$w') } },
      // One row per learner and cell: a cell counts different learners, never clicks.
      { $group: { _id: { k: '$k', x: '$x', y: '$y' } } },
      {
        $facet: {
          learners: [{ $group: { _id: '$_id.k' } }, { $count: 'n' }],
          cells: [
            { $group: { _id: { x: '$_id.x', y: '$_id.y' }, n: { $sum: 1 } } },
            { $match: { n: { $gte: HEATMAP_MIN_LEARNERS } } },
          ],
        },
      },
    ])
    .toArray();
  const learnerCount = facets?.learners[0]?.n ?? 0;
  const base = {
    modelId: scope.modelId,
    textureId: scope.textureId,
    modelVersion: scope.modelVersion,
    grid: HEATMAP_GRID,
    lastDay: scope.lastDay,
  } as const;
  const count = heatmapBand(learnerCount);
  if (count === null) return { ...base, learnerCount: null, cells: [] };
  const rank = (band: HeatmapBand) => HEATMAP_BANDS.indexOf(band);
  const cells = (facets?.cells ?? [])
    .flatMap(({ _id, n }): HeatmapCell[] => {
      const band = heatmapBand(n);
      return band === null ? [] : [{ x: _id.x, y: _id.y, learners: band, areaId: null }];
    })
    .sort((a, b) => rank(b.learners) - rank(a.learners) || a.y - b.y || a.x - b.x);
  return { ...base, learnerCount: count, cells };
}
