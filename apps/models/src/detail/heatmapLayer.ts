import { AREA_ALPHA_THRESHOLD, AREA_COLOR_TOLERANCE, channelDistance, type RgbaImage } from '@mish/model-files';
import type { HeatmapBand, HeatmapCell } from '@mish/api-client/analytics';

/** R90: cells per side of the grid over the texture's UV square (the server's `grid`). */
export const GRID = 32;
/** The table under the map lists the busiest cells only (PLAN PV-9: top 20). */
export const MAX_TABLE_CELLS = 20;
/** Samples per side of a cell when its area is looked up (a 4k mask has 128 px per cell; 16 × 16 is plenty). */
const SAMPLES = 16;

/**
 * Where a grid cell is drawn over the picture, in grid units from the top left. The viewer reads a pick's colour at
 * pixel row `(1 − v)·height` (@mish/3d-viewer EventManager), so v = 0 is the bottom row of the picture: grid row y
 * is drawn 31 − y cells from the top.
 */
export const cellRect = (cell: Pick<HeatmapCell, 'x' | 'y'>) => ({ x: cell.x, y: GRID - 1 - cell.y });

/** The position the table shows, counted from 1 from the left and from the top (as the teacher sees the picture). */
export const cellPosition = (cell: Pick<HeatmapCell, 'x' | 'y'>) => ({ column: cell.x + 1, row: GRID - cell.y });

const BANDS: readonly HeatmapBand[] = ['5-9', '10-19', '20-49', '50+'];
/** The bands in order (round 3: the server sends bands, never exact counts): 0 = 5-9 … 3 = 50+. */
export const bandRank = (band: HeatmapBand): number => BANDS.indexOf(band);
/** A band as the page writes it: a range with an en dash (`5–9`), `50+` as it is. */
export const bandLabel = (band: HeatmapBand): string => band.replace('-', '–');

/** Fill opacity of a cell by its band's rank: 0.35 at the lowest band shown, 0.9 at the highest; never invisible. */
export function cellOpacity(rank: number, min: number, max: number): number {
  if (max <= min) return 0.9;
  return 0.35 + (0.55 * (rank - min)) / (max - min);
}

/**
 * The two lines around every cell (#387, WCAG 1.4.11): a dark edge with a thinner light line over its middle, so one of
 * them borders the texture at 3:1 whatever its colour (a fill alone vanished on a red area, ~1.24:1). Widths in screen
 * pixels (non-scaling stroke); the colours are the mode-independent tokens heat-edge and heat-halo, proved in
 * packages/tokens/tests/highlight.test.ts.
 */
export const CELL_EDGE = { stroke: 'var(--mish-color-heat-edge)', strokeWidth: 3 } as const;
export const CELL_HALO = { stroke: 'var(--mish-color-heat-halo)', strokeWidth: 1 } as const;

/** The rows of the table: the first cells in the server's order (highest band first, then row and column). */
export const tableCells = <T>(cells: readonly T[]): T[] => cells.slice(0, MAX_TABLE_CELLS);

export const cellKey = (cell: Pick<HeatmapCell, 'x' | 'y'>) => `${cell.x},${cell.y}`;

const toRgb = (color: string) => Number.parseInt(color.slice(1), 16);

/**
 * The area of the texture's mask each cell mostly covers (the contract's `areaId`, which the server leaves null: PV-9
 * names it here, where the owner already has the picture and the areas). A pixel belongs to an area within the viewer's
 * tolerance (AREA_COLOR_TOLERANCE per channel, opaque above AREA_ALPHA_THRESHOLD: the same rule as the viewer's mask);
 * the area with most sampled pixels wins, none = null ("outside the areas"). Key: `x,y`.
 */
export function areaOfCells(
  image: RgbaImage,
  cells: readonly Pick<HeatmapCell, 'x' | 'y'>[],
  areas: readonly { areaId: string; color: string }[],
): Map<string, string | null> {
  const colors = areas.map((a) => ({ areaId: a.areaId, rgb: toRgb(a.color) }));
  const out = new Map<string, string | null>();
  for (const cell of cells) {
    const rect = cellRect(cell);
    const left = Math.floor((rect.x * image.width) / GRID);
    const right = Math.max(left + 1, Math.floor(((rect.x + 1) * image.width) / GRID));
    const top = Math.floor((rect.y * image.height) / GRID);
    const bottom = Math.max(top + 1, Math.floor(((rect.y + 1) * image.height) / GRID));
    const stepX = Math.max(1, Math.floor((right - left) / SAMPLES));
    const stepY = Math.max(1, Math.floor((bottom - top) / SAMPLES));
    const counts = new Map<string, number>();
    for (let row = top; row < bottom; row += stepY)
      for (let col = left; col < right; col += stepX) {
        const p = (row * image.width + col) * 4;
        if ((image.data[p + 3] ?? 0) <= AREA_ALPHA_THRESHOLD) continue;
        const rgb = (image.data[p]! << 16) | (image.data[p + 1]! << 8) | image.data[p + 2]!;
        const hit = colors.find((c) => channelDistance(c.rgb, rgb) <= AREA_COLOR_TOLERANCE);
        if (hit !== undefined) counts.set(hit.areaId, (counts.get(hit.areaId) ?? 0) + 1);
      }
    let best: string | null = null;
    let most = 0;
    for (const [areaId, n] of counts)
      if (n > most) {
        best = areaId;
        most = n;
      }
    out.set(cellKey(cell), best);
  }
  return out;
}
