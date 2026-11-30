// Areas CSV against its texture mask (#43): the teacher learns before publishing that an area of the CSV is not in the
// picture (with the nearest colour that is), that the picture has a colour no CSV line names, or that two CSV colours
// are too close to tell apart. Warnings only (the model can still be saved and published, #46 asks first).
//
// Why these numbers (measured on the real femur masks, 4096 × 4096 JPG, every CSV colour present, M2-14a report):
// - A pixel belongs to an area within AREA_COLOR_TOLERANCE per channel, the same rule the viewer's mask uses
//   (@mish/3d-viewer COLOR_TOLERANCE), so "present" means "the viewer will highlight it". The real masks keep the
//   most frequent colour of every area within 1 of its CSV value.
// - JPG rings around sharp edges: pixels next to an edge drift up to ~30 from the area's colour. Pixels within
//   JPEG_HALO of a named colour (or of the white/black background) are that colour's halo, never an unnamed area.
// - Edges also leave blends of the two neighbouring colours (a thin line of changing colours). An unnamed area is
//   looked for only among "flat" pixels (right and lower neighbour within tolerance): inside an area nearly all are,
//   on an edge nearly none. On the femur masks the largest left-over cluster of flat pixels was 0.0011 % of the
//   picture (also re-encoded at JPG quality 30 and downscaled); a real unnamed area (the smallest femur area left
//   out of the CSV) was 0.15 %. UNNAMED_MIN_SHARE = 0.01 % sits between with a margin of ~9× and ~15×; a 128 px
//   texture with three stripes (the e2e fixture) has no flat left-over at all.
// - Two CSV colours closer than 2 × tolerance overlap in the viewer (a pixel matches both), so they are "similar".
// Pure: the upload form runs it in a worker over decoded pixels; nothing here touches the DOM.
import type { Area } from './csv.js';
import type { FileFinding } from './types.js';

/** Per channel; equal to @mish/3d-viewer `COLOR_TOLERANCE` (tools/ci area-color-tolerance.test.ts keeps them equal). */
export const AREA_COLOR_TOLERANCE = 8;
/** How far JPG compression drifts pixels at the edge of an area (per channel). */
export const JPEG_HALO = 24;
/** Pixels at or below this alpha are outside every area (= viewer `ALPHA_THRESHOLD`, same tools/ci test). */
export const AREA_ALPHA_THRESHOLD = 10;
/** A colour of the picture no CSV line names is reported from this share of the picture's pixels. */
export const UNNAMED_MIN_SHARE = 1 / 10000;
/** A CSV colour counts as present from this share of the picture's pixels within tolerance (and a peak there). */
export const PRESENT_MIN_SHARE = 1 / 10000;
/** Longest side the form decodes for the check (nearest-neighbour downscale keeps the colours exact). */
export const MAX_COLOR_CHECK_SIDE = 4096;
/** At most this many warnings of each kind, so a wrong CSV does not flood the panel. */
export const MAX_COLOR_FINDINGS = 10;

/** Decoded pixels, RGBA row by row (ImageData). */
export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: ArrayLike<number>;
}

const BACKGROUND = [0xffffff, 0x000000] as const;

const hex = (rgb: number) => `#${rgb.toString(16).padStart(6, '0')}`;
const toRgb = (color: string) => Number.parseInt(color.slice(1), 16);
/** Largest per-channel difference (the viewer's matching rule). */
export function channelDistance(a: number, b: number): number {
  return Math.max(
    Math.abs((a >> 16) - (b >> 16)),
    Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)),
    Math.abs((a & 255) - (b & 255)),
  );
}
const euclid = (a: number, b: number) =>
  ((a >> 16) - (b >> 16)) ** 2 + (((a >> 8) & 255) - ((b >> 8) & 255)) ** 2 + ((a & 255) - (b & 255)) ** 2;

/** CSV colours that the viewer could not tell apart (their tolerance boxes overlap), one warning per pair. */
export function similarAreaColors(areas: readonly Area[]): FileFinding[] {
  const findings: FileFinding[] = [];
  for (let i = 0; i < areas.length; i++)
    for (let j = i + 1; j < areas.length; j++) {
      const a = areas[i]!;
      const b = areas[j]!;
      if (channelDistance(toRgb(a.color), toRgb(b.color)) <= 2 * AREA_COLOR_TOLERANCE)
        findings.push({
          code: 'AREA_COLORS_SIMILAR',
          severity: 'warning',
          params: { color: a.color, name: a.name, other: b.color, otherName: b.name },
        });
    }
  return findings.slice(0, MAX_COLOR_FINDINGS);
}

const colorAt = (data: ArrayLike<number>, p: number) =>
  (data[p + 3] ?? 0) > AREA_ALPHA_THRESHOLD ? (data[p]! << 16) | (data[p + 1]! << 8) | data[p + 2]! : -1;

/**
 * Exact colour → pixel count of the opaque pixels (`all`), and of the "flat" ones (`flat`): a pixel whose right and
 * lower neighbours are within tolerance of it. Inside an area nearly every pixel is flat; the blend between two
 * areas (or an area and the background) that JPG and anti-aliasing leave at an edge is a thin line of changing
 * colours and nearly never is. An unnamed area is looked for among flat pixels only, so edges of a small texture
 * (where they are a large share of the picture) do not read as areas. Runs of one colour cost one map update.
 */
function histograms(image: RgbaImage): { all: Map<number, number>; flat: Map<number, number> } {
  const all = new Map<number, number>();
  const flat = new Map<number, number>();
  const { data, width, height } = image;
  const add = (map: Map<number, number>, color: number, n: number) => {
    if (color >= 0 && n > 0) map.set(color, (map.get(color) ?? 0) + n);
  };
  for (let y = 0; y < height; y++) {
    let previous = -1;
    let run = 0;
    let flatRun = 0;
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const color = colorAt(data, p);
      if (color !== previous) {
        add(all, previous, run);
        add(flat, previous, flatRun);
        previous = color;
        run = 0;
        flatRun = 0;
      }
      run++;
      if (color < 0) continue;
      const right = x + 1 < width ? colorAt(data, p + 4) : color;
      const below = y + 1 < height ? colorAt(data, p + width * 4) : color;
      if (
        right >= 0 &&
        below >= 0 &&
        channelDistance(color, right) <= AREA_COLOR_TOLERANCE &&
        channelDistance(color, below) <= AREA_COLOR_TOLERANCE
      )
        flatRun++;
    }
    add(all, previous, run);
    add(flat, previous, flatRun);
  }
  return { all, flat };
}

interface Cluster {
  /** The most frequent exact colour of the cluster. */
  readonly mode: number;
  readonly count: number;
}

const BIN = (rgb: number) => (((rgb >> 19) & 31) << 10) | (((rgb >> 11) & 31) << 5) | ((rgb >> 3) & 31);

/**
 * Groups colours into clusters: bins of 8 per channel, the fullest bin takes its 26 neighbours (a colour ±8..16), and
 * a cluster is kept from `minCount` pixels. JPG noise spreads an area over neighbouring colours; the cluster sums them.
 */
function clusters(colors: Iterable<[number, number]>, minCount: number): Cluster[] {
  const count = new Float64Array(32768);
  const top = new Int32Array(32768).fill(-1);
  const topCount = new Float64Array(32768);
  for (const [color, n] of colors) {
    const bin = BIN(color);
    count[bin] = count[bin]! + n;
    if (n > topCount[bin]!) {
      topCount[bin] = n;
      top[bin] = color;
    }
  }
  const order = [...count.keys()].filter((bin) => count[bin]! > 0).sort((a, b) => count[b]! - count[a]!);
  const used = new Uint8Array(32768);
  const result: Cluster[] = [];
  for (const bin of order) {
    if (used[bin]) continue;
    const r = bin >> 10;
    const g = (bin >> 5) & 31;
    const b = bin & 31;
    let total = 0;
    let mode = -1;
    let modeCount = -1;
    for (let dr = -1; dr <= 1; dr++)
      for (let dg = -1; dg <= 1; dg++)
        for (let db = -1; db <= 1; db++) {
          const [nr, ng, nb] = [r + dr, g + dg, b + db];
          if (nr < 0 || ng < 0 || nb < 0 || nr > 31 || ng > 31 || nb > 31) continue;
          const next = (nr << 10) | (ng << 5) | nb;
          if (used[next] || count[next] === 0) continue;
          used[next] = 1;
          total += count[next]!;
          if (topCount[next]! > modeCount) {
            modeCount = topCount[next]!;
            mode = top[next]!;
          }
        }
    if (total >= minCount) result.push({ mode, count: total });
  }
  return result.sort((a, b) => b.count - a.count);
}

/** Colours no other line names (the comparisons below must not count a neighbouring real area against this one). */
const notOtherNamed = (color: number, named: readonly number[], index: number) =>
  !named.some((other, i) => i !== index && channelDistance(color, other) <= AREA_COLOR_TOLERANCE);

/**
 * Is CSV colour `index` in the picture: enough pixels within tolerance, and their most frequent colour is a peak, not
 * the halo of a nearby colour (a mistyped `#0404e4` next to a real `#0000fe` catches JPG halo pixels of the real one,
 * but a flat colour just outside the tolerance is far more frequent). Colours other lines name are not compared, and
 * halo pixels are never flat, so two
 * real areas 17–24 apart both count as present.
 */
function isPresent(
  counts: readonly [number, number][],
  flat: ReadonlyMap<number, number>,
  named: readonly number[],
  index: number,
  pixels: number,
) {
  const rgb = named[index]!;
  let within = 0;
  let peak = 0;
  let shellPeak = 0;
  for (const [color, n] of counts) {
    const d = channelDistance(color, rgb);
    if (d <= AREA_COLOR_TOLERANCE) {
      within += n;
      peak = Math.max(peak, n);
    } else if (d <= JPEG_HALO && notOtherNamed(color, named, index))
      // Flat pixels only: the halo and edge blends of a large neighbour area are not flat, a real area next to a typo is.
      shellPeak = Math.max(shellPeak, flat.get(color) ?? 0);
  }
  return within >= Math.max(1, pixels * PRESENT_MIN_SHARE) && peak >= shellPeak;
}

/**
 * "Did you mean" for a missing CSV colour: the most frequent colour within 2 × JPEG_HALO that no other line names (a
 * typo of a real colour), when it is frequent enough to be an area; otherwise the closest unnamed cluster.
 */
function nearestColor(
  counts: readonly [number, number][],
  named: readonly number[],
  index: number,
  pixels: number,
  unnamed: readonly Cluster[],
): number | undefined {
  const rgb = named[index]!;
  let best = -1;
  let bestCount = Math.max(1, pixels * PRESENT_MIN_SHARE) - 1;
  for (const [color, n] of counts)
    if (n > bestCount && channelDistance(color, rgb) <= 2 * JPEG_HALO && notOtherNamed(color, named, index))
      [best, bestCount] = [color, n];
  if (best >= 0) return best;
  return [...unnamed].sort((a, b) => euclid(a.mode, rgb) - euclid(b.mode, rgb))[0]?.mode;
}

/**
 * Warnings of a texture mask against its areas CSV (#43): AREA_COLOR_MISSING (a CSV colour the picture does not
 * have; `_NEAREST` adds the closest unnamed colour of the picture), AREA_COLOR_UNNAMED (a colour of the picture no
 * line names). Similar CSV colours are `similarAreaColors` (they need no pixels).
 */
export function checkAreaColors(image: RgbaImage, areas: readonly Area[]): FileFinding[] {
  const pixels = image.width * image.height;
  if (pixels === 0) return [];
  const named = areas.map((area) => toRgb(area.color));
  // White and black are the background of a mask, unless a line names them.
  const background = BACKGROUND.filter((bg) => !named.some((c) => channelDistance(c, bg) <= AREA_COLOR_TOLERANCE));
  const notBackground = ([color]: [number, number]) =>
    !background.some((bg) => channelDistance(color, bg) <= JPEG_HALO);
  const { all, flat } = histograms(image);
  const counts = [...all].filter(notBackground);

  const unnamed = clusters(
    [...flat].filter(notBackground).filter(([color]) => !named.some((c) => channelDistance(color, c) <= JPEG_HALO)),
    Math.max(1, pixels * UNNAMED_MIN_SHARE),
  );
  const missing: FileFinding[] = [];
  areas.forEach((area, index) => {
    if (isPresent(counts, flat, named, index, pixels)) return;
    const nearest = nearestColor(counts, named, index, pixels, unnamed);
    missing.push(
      nearest !== undefined
        ? {
            code: 'AREA_COLOR_MISSING_NEAREST',
            severity: 'warning',
            params: { color: area.color, name: area.name, nearest: hex(nearest) },
          }
        : { code: 'AREA_COLOR_MISSING', severity: 'warning', params: { color: area.color, name: area.name } },
    );
  });
  const extra: FileFinding[] = unnamed.slice(0, MAX_COLOR_FINDINGS).map((cluster) => ({
    code: 'AREA_COLOR_UNNAMED',
    severity: 'warning',
    params: { color: hex(cluster.mode), percent: Math.max(0.1, Math.round((cluster.count / pixels) * 1000) / 10) },
  }));
  return [...missing.slice(0, MAX_COLOR_FINDINGS), ...extra];
}
