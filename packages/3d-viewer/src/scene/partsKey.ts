// #455: which texel of an areas texture is an area and which is the empty (white) surface between areas, and the
// premultiplied coverage texture built from it. Pure, so it runs in the mask worker and in unit tests alike.

/**
 * The white key (sRGB, 0–1). The areas textures are painted on white and saved as JPEG: the white is not exactly white
 * and edges carry chroma noise. A texel whose darkest channel is at or above `hi` is empty, at or below `lo` an area,
 * a ramp in between; a texel with chroma (max − min) of at least `chroma` is an area however light (pale area colours
 * such as `#aed8e6`, chroma 0.22, darkest 0.68), with a ramp of `ramp` below it. Alpha at or below `alphaMin` (of 255)
 * is empty, as for the highlight (`ALPHA_THRESHOLD`). The values are the ones the femur prototype of #455 needed.
 */
export const PARTS_KEY = { lo: 0.72, hi: 0.82, chroma: 0.16, ramp: 0.04, alphaMin: 10 } as const;

const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/** Coverage 0–1 of one texel (sRGB bytes as a canvas reads them, alpha 0–255): 1 = area, 0 = the empty surface. */
export function partsCoverage(r: number, g: number, b: number, a = 255): number {
  if (a <= PARTS_KEY.alphaMin) return 0;
  const darkest = Math.min(r, g, b) / 255;
  const chroma = Math.max(r, g, b) / 255 - darkest;
  const dark = 1 - smoothstep(PARTS_KEY.lo, PARTS_KEY.hi, darkest);
  const coloured = smoothstep(PARTS_KEY.chroma - PARTS_KEY.ramp, PARTS_KEY.chroma, chroma);
  return Math.max(dark, coloured);
}

const toLinear = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  toLinear[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const toSrgbByte = (linear: number) =>
  Math.round(255 * (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055));

/**
 * How a texel is un-mixed from white towards the area colours of its CSV (sRGB, 0–1, distances Euclidean in sRGB):
 * - `full`: a texel this close to an area colour may be that colour itself (JPEG noise inside an area); within `sure`
 *   it certainly is;
 * - `mix`: what explaining a texel as a mix costs more than as an area colour itself (a mix of white and an area, or
 *   of two areas, is rarer than the area);
 * - `fit`, `angle`: how far off the line from white to an area colour (or the plane of two) a texel may lie and still
 *   be that area mixed with white: `fit`, or `angle` × its distance from white, whichever is more;
 * - `noise`: a mix this close to the full area colour, along its line, is the area colour (JPEG noise);
 * - `min`: less of an area than this is the empty surface (a JPEG speck or faint ringing in the white);
 * - `reach`: how far (texels) a texel that is no area colour for sure looks for the colours of the areas around it,
 *   and how thick the edge of an area that looks like a paler area colour may be;
 * - `stroke`: a colour of no area whose darkest channel is at most this is kept as it is (a stroke painted by hand).
 */
export const PARTS_UNMIX = {
  full: 0.2,
  sure: 0.05,
  mix: 0.08,
  fit: 0.06,
  angle: 0.25,
  noise: 0.12,
  min: 0.2,
  reach: 2,
  stroke: 0.4,
} as const;

/** `#rrggbb` → sRGB bytes; `null` for anything else. */
export function parseColour(value: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const n = Number.parseInt(match[1]!, 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

/** Why an areas texture cannot be shown over the main texture. */
export type PartsCoverProblem = 'no-palette' | 'palette-mismatch';
export class PartsCoverError extends Error {
  readonly problem: PartsCoverProblem;
  constructor(problem: PartsCoverProblem) {
    super(problem);
    this.problem = problem;
  }
}
/**
 * At least this share of the texels the white key rates an area must be un-mixed to the CSV's colours; fewer = the CSV
 * does not describe this texture.
 */
const MATCHED_MIN = 0.5;

/**
 * The premultiplied coverage texture of an areas texture (RGBA rows as read, `width` × `height`) with the area colours
 * of its CSV (`palette`, sRGB bytes): rgb = the area's colour × coverage in linear light, stored sRGB-encoded (the GPU
 * decodes it before filtering, so mipmaps and bilinear filtering average premultiplied linear colours), alpha =
 * coverage. Over the main texture the shader draws `rgb + (1 − a) · main`: filtering a premultiplied texture mixes an
 * area with *nothing*, never with the white between areas, at any level of detail.
 *
 * A texel is what painting and JPEG made of the area colours and white, mixed in sRGB (a canvas and a JPEG mix there).
 * It is explained by the cheapest of ({@link PARTS_UNMIX}):
 * - an area colour A itself, within `full` of it: A, alpha 1 – inside a pale area (`#aed8e6`) JPEG noise never lets the
 *   main texture through;
 * - a mix of A and white, `c = t · A + (1 − t) · white`, A the colour whose line from white is nearest (least squares
 *   `t`); within `noise` of A along it, A;
 * - two areas meeting, `t₁ · A₁ + t₂ · A₂ + (1 − t₁ − t₂) · white`, A₁ and A₂ the two nearest lines: a red|blue edge
 *   texel is part red, part blue (never a third colour) and covers fully.
 * Less of an area than `min` is the empty surface (JPEG specks and faint ringing in the white). A texel off every line
 * is a colour of no area: dark (`stroke`, painted by hand) as it is, anything lighter (an antialiased grey, a JPEG
 * fringe) the empty surface – on the femur textures such texels are only JPEG fringes, which would be light specks.
 *
 * The edge of an area can look like another, paler area colour (yellow mixed with white is close to a pale yellow of
 * the CSV; a blue mixed with white can be a pale blue of the CSV exactly) or like a mix of a darker one (JPEG darkens a
 * pale edge). So, after every texel on its own:
 * - a run of at most `reach` texels of a colour between the white and an area of a darker colour it is lighter than
 *   (near its line; a row or a column) is that darker area's edge, as much of it as the texels have along its line;
 * - a texel that is not an area colour for sure (within `sure`) is explained again with only the colours that are for
 *   sure within `reach` texels around it, when its own explanation uses another one;
 * - a texel that is part of a colour and white, beside a paler colour of that colour's line (a pale blue area beside a
 *   blue one), is part of each instead of white: the seam covers fully.
 * A palette colour the white key rates empty ({@link partsCoverage} 0, near white) has no line from white: its area is
 * the empty surface. With no palette colour left, or fewer than half the texels the white key rates an area explained
 * by the palette, the CSV does not describe the texture: {@link PartsCoverError} (the scene then shows it as it is).
 * Per texel O(palette); a 4096² texture takes a fraction of a second in the worker (up to about 2 s for a texture of
 * random colours).
 */
export function premultiplyParts(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  palette: readonly (readonly [number, number, number])[],
): Uint8Array {
  // (At most 253: a label per texel is a byte.)
  const colours = palette.filter(([r, g, b]) => partsCoverage(r, g, b) > 0).slice(0, UNSURE - 1);
  if (!colours.length) throw new PartsCoverError('no-palette');
  const n = colours.length;
  // Per colour: its direction away from white (sRGB) and its squared length.
  const ax = new Float64Array(n);
  const ay = new Float64Array(n);
  const az = new Float64Array(n);
  const aa = new Float64Array(n);
  let shortest = Infinity;
  colours.forEach(([r, g, b], k) => {
    ax[k] = 1 - r / 255;
    ay[k] = 1 - g / 255;
    az[k] = 1 - b / 255;
    aa[k] = ax[k]! ** 2 + ay[k]! ** 2 + az[k]! ** 2;
    shortest = Math.min(shortest, Math.sqrt(aa[k]!));
  });
  const { full, sure, mix, fit, angle, noise, min, reach, stroke } = PARTS_UNMIX;
  const full2 = full * full;
  const sure2 = sure * sure;
  const mix2 = mix * mix;
  // Nearer white than `min` of the shortest line: below `min` on every line.
  const blank2 = (min * shortest) ** 2;
  /** `paler[j * n + k]`: colour j is colour k mixed with white (on k's line, short of k). */
  const paler = new Uint8Array(n * n);
  /**
   * `lighter[j * n + k]`: colour j is lighter than colour k, towards white within twice `angle` of k's line – what a
   * JPEG edge of k can look like (its chroma is blurred and shifted: #2da84a's edge can be the pale #87ffc2).
   */
  const lighter = new Uint8Array(n * n);
  /** Where colour j lies on colour k's line (0 white, 1 k). */
  const along = new Float64Array(n * n);
  for (let j = 0; j < n; j++)
    for (let k = 0; k < n; k++) {
      const dot = ax[j]! * ax[k]! + ay[j]! * ay[k]! + az[j]! * az[k]!;
      const off = aa[j]! - (dot * dot) / aa[k]!;
      along[j * n + k] = dot / aa[k]!;
      if (j === k || dot <= 0 || dot >= aa[k]!) continue;
      if (off <= Math.max(fit * fit, angle * angle * aa[j]!)) paler[j * n + k] = 1;
      if (off <= 4 * angle * angle * aa[j]!) lighter[j * n + k] = 1;
    }

  /** The explanation of the last texel {@link explain}ed: colours A (and B), how much of each, A for sure. */
  let A = -1;
  let B = -1;
  let t1 = 0;
  let t2 = 0;
  let certain = false;
  /** Explains a texel (`d` = white − its colour) with the palette colours `ids[0 … m)`. */
  const explain = (dx: number, dy: number, dz: number, ids: Int32Array, m: number): void => {
    A = B = -1;
    t1 = t2 = 0;
    certain = false;
    const dd = dx * dx + dy * dy + dz * dz;
    if (dd < blank2) return;
    let solid = -1;
    let solidCost = full2;
    let best = -1;
    let bestT = 0;
    let bestR = Infinity;
    let next = -1;
    let nextR = Infinity;
    for (let j = 0; j < m; j++) {
      const k = ids[j]!;
      const dot = dx * ax[k]! + dy * ay[k]! + dz * az[k]!;
      const own = dd - 2 * dot + aa[k]!;
      if (own <= solidCost) {
        solid = k;
        solidCost = own;
      }
      const t = dot > 0 ? Math.min(1, dot / aa[k]!) : 0;
      const off = dd - 2 * t * dot + t * t * aa[k]!;
      if (off < bestR) {
        next = best;
        nextR = bestR;
        best = k;
        bestR = off;
        bestT = t;
      } else if (off < nextR) {
        next = k;
        nextR = off;
      }
    }
    const fit2 = Math.max(fit * fit, angle * angle * dd);
    let cost = Infinity;
    if (solid >= 0) {
      A = solid;
      t1 = 1;
      cost = solidCost;
      certain = solidCost <= sure2;
    }
    if (bestR <= fit2 && bestR + mix2 < cost) {
      A = best;
      // Within JPEG noise of the full colour: the area itself.
      t1 = (1 - bestT) * Math.sqrt(aa[best]!) <= noise ? 1 : bestT;
      cost = bestR + mix2;
      certain = false;
    }
    if (next < 0 || 2 * mix2 >= cost) return;
    // Two areas meeting: white − c = s₁ · a₁ + s₂ · a₂ (least squares, the 2 × 2 normal equations).
    const a12 = ax[best]! * ax[next]! + ay[best]! * ay[next]! + az[best]! * az[next]!;
    const d1 = dx * ax[best]! + dy * ay[best]! + dz * az[best]!;
    const d2 = dx * ax[next]! + dy * ay[next]! + dz * az[next]!;
    const det = aa[best]! * aa[next]! - a12 * a12;
    if (det <= 1e-9) return;
    const s1 = (d1 * aa[next]! - d2 * a12) / det;
    const s2 = (d2 * aa[best]! - d1 * a12) / det;
    const ex = dx - s1 * ax[best]! - s2 * ax[next]!;
    const ey = dy - s1 * ay[best]! - s2 * ay[next]!;
    const ez = dz - s1 * az[best]! - s2 * az[next]!;
    const off = ex * ex + ey * ey + ez * ez;
    if (s1 <= 0 || s2 <= 0 || off > fit2 || off + 2 * mix2 >= cost) return;
    A = best;
    B = next;
    t1 = s1;
    t2 = s2;
    certain = false;
  };

  const count = width * height;
  const out = new Uint8Array(count * 4);
  /** Writes the last explanation of the texel at `p` (its colour r, g, b as read). */
  const write = (p: number, r: number, g: number, b: number): void => {
    if (A < 0) {
      // A colour of no area: dark (a stroke painted by hand) as it is, anything lighter (an antialiased grey, a JPEG
      // fringe off every line) the empty surface.
      const kept = Math.min(r, g, b) <= stroke * 255;
      out[p] = kept ? r : 0;
      out[p + 1] = kept ? g : 0;
      out[p + 2] = kept ? b : 0;
      out[p + 3] = kept ? 255 : 0;
      return;
    }
    let cover = t1 + t2;
    if (cover < min) {
      out[p] = out[p + 1] = out[p + 2] = out[p + 3] = 0;
      return;
    }
    const first = colours[A]!;
    if (B < 0 && cover >= 1) {
      out[p] = first[0];
      out[p + 1] = first[1];
      out[p + 2] = first[2];
      out[p + 3] = 255;
      return;
    }
    const scale = cover > 1 ? 1 / cover : 1;
    cover = Math.min(1, cover);
    const second = B >= 0 ? colours[B]! : first;
    out[p] = toSrgbByte((toLinear[first[0]]! * t1 + toLinear[second[0]]! * t2) * scale);
    out[p + 1] = toSrgbByte((toLinear[first[1]]! * t1 + toLinear[second[1]]! * t2) * scale);
    out[p + 2] = toSrgbByte((toLinear[first[2]]! * t1 + toLinear[second[2]]! * t2) * scale);
    out[p + 3] = Math.round(cover * 255);
  };

  const all = Int32Array.from({ length: n }, (_, k) => k);
  /** Per texel: the area colour it is for sure, {@link UNSURE} (drawn, but not for sure), or {@link NOTHING}. */
  const label = new Uint8Array(count).fill(NOTHING);
  /** Per texel: the (first) area colour it is drawn in, {@link NOTHING} for none. */
  const colourOf = new Uint8Array(count).fill(NOTHING);
  let inked = 0;
  let matched = 0;
  // 1. Every texel with every colour. A colour's answer is kept (JPEG areas repeat colours): its RGBA bytes, its label,
  // whether the white key rates it an area (1) and the palette explains it (2).
  const pixels = new Uint32Array(out.buffer);
  const keys = new Int32Array(CACHE).fill(-1);
  const answers = new Uint32Array(CACHE);
  const labels = new Uint8Array(CACHE);
  const firsts = new Uint8Array(CACHE);
  const flags = new Uint8Array(CACHE);
  for (let i = 0, p = 0; i < count; i++, p += 4) {
    if (rgba[p + 3]! <= PARTS_KEY.alphaMin) continue;
    const r = rgba[p]!;
    const g = rgba[p + 1]!;
    const b = rgba[p + 2]!;
    const colour = (r << 16) | (g << 8) | b;
    const slot = Math.imul(colour, 0x9e3779b1) >>> (32 - CACHE_BITS);
    if (keys[slot] !== colour) {
      explain(1 - r / 255, 1 - g / 255, 1 - b / 255, all, n);
      write(p, r, g, b);
      keys[slot] = colour;
      answers[slot] = pixels[i]!;
      labels[slot] = A < 0 ? NOTHING : certain ? A : UNSURE;
      firsts[slot] = A < 0 ? NOTHING : A;
      flags[slot] = (partsCoverage(r, g, b) >= 0.5 ? 1 : 0) | (A >= 0 ? 2 : 0);
    } else pixels[i] = answers[slot]!;
    label[i] = labels[slot]!;
    colourOf[i] = firsts[slot]!;
    if (flags[slot]! & 1) {
      inked++;
      if (flags[slot]! & 2) matched++;
    }
  }
  if (inked && matched < MATCHED_MIN * inked) throw new PartsCoverError('palette-mismatch');

  // 2. The colours around: the edge of an area that looks like a paler area colour, a texel drawn in a colour that no
  // texel around it has for sure (explained again with the colours they have for sure), the seam of a colour and a
  // paler one of its line.
  const around = new Int32Array(n);
  const seen = new Int32Array(n).fill(-1);
  /**
   * The colour of the area a run of at most `reach` texels drawn in `own` through texel `i` lies on, along a row or
   * a column: on one side a darker area `own` is lighter than, on the other the white (or a faint mix); or -1.
   */
  const fringe = (i: number, x: number, y: number, own: number): number => {
    let k = run(i, own, 1, width - 1 - x, x);
    if (k < 0) k = run(i, own, -1, x, width - 1 - x);
    if (k < 0) k = run(i, own, width, height - 1 - y, y);
    if (k < 0) k = run(i, own, -width, y, height - 1 - y);
    return k;
  };
  /** {@link fringe} along step `d`, with `up` texels ahead and `down` behind. */
  const run = (i: number, own: number, d: number, up: number, down: number): number => {
    // Ahead to the other colour, back to the white, over `own` only.
    let a = 1;
    while (a <= up && a <= reach && colourOf[i + a * d] === own) a++;
    if (a > up || a > reach) return -1;
    const j = i + a * d;
    const k = colourOf[j]!;
    // (The area itself: two texels of it nearly covered – not a JPEG-darkened edge texel of a pale area drawn as a
    // darker colour.)
    if (k >= n || !lighter[own * n + k] || a === up || colourOf[j + d] !== k) return -1;
    if (out[j * 4 + 3]! < 230 || out[(j + d) * 4 + 3]! < 230) return -1;
    let b = 1;
    while (b <= down && a + b <= reach && colourOf[i - b * d] === own) b++;
    return b <= down && a + b <= reach + 1 && out[(i - b * d) * 4 + 3]! < 128 ? k : -1;
  };
  // A run of at most `reach` texels of one colour between an area of a darker colour and the white is that area's edge
  // (a JPEG edge of a blue area can match a pale blue area colour of the CSV), and no more that colour for its
  // neighbours.
  const edgeOf = new Uint8Array(count).fill(NOTHING);
  for (let i = 0; i < count; i++) {
    const own = colourOf[i]!;
    if (own >= n) continue;
    const x = i % width;
    const y = (i - x) / width;
    // (The texels beside it the same colour: in no run of `reach` = 2 or fewer.)
    if (
      x > 0 &&
      x < width - 1 &&
      y > 0 &&
      y < height - 1 &&
      colourOf[i - 1] === own &&
      colourOf[i + 1] === own &&
      colourOf[i - width] === own &&
      colourOf[i + width] === own
    )
      continue;
    const k = fringe(i, x, y, own);
    if (k >= 0) edgeOf[i] = k;
  }
  for (let i = 0; i < count; i++) {
    const k = edgeOf[i]!;
    if (k >= n) continue;
    // As much of k as the texel's colour has along k's line (whatever its hue: the edge's chroma is not k's).
    const p = i * 4;
    const dot = (1 - rgba[p]! / 255) * ax[k]! + (1 - rgba[p + 1]! / 255) * ay[k]! + (1 - rgba[p + 2]! / 255) * az[k]!;
    const t = Math.min(1, Math.max(0, dot / aa[k]!));
    A = k;
    B = -1;
    t1 = (1 - t) * Math.sqrt(aa[k]!) <= noise ? 1 : t;
    t2 = 0;
    write(p, rgba[p]!, rgba[p + 1]!, rgba[p + 2]!);
    label[i] = UNSURE;
    colourOf[i] = k;
  }
  for (let i = 0; i < count; i++) {
    const own = label[i]!;
    if (own === NOTHING || edgeOf[i]! < n) continue;
    const x = i % width;
    const y = (i - x) / width;
    // Inside an area (a texel beside it the same colour for sure): nothing to do.
    if (
      own !== UNSURE &&
      ((x > 0 && label[i - 1] === own) ||
        (x < width - 1 && label[i + 1] === own) ||
        (y > 0 && label[i - width] === own) ||
        (y < height - 1 && label[i + width] === own))
    )
      continue;
    let m = 0;
    for (let v = Math.max(0, y - reach); v <= Math.min(height - 1, y + reach); v++)
      for (let u = Math.max(0, x - reach); u <= Math.min(width - 1, x + reach); u++) {
        const j = v * width + u;
        const k = label[j]!;
        if (j !== i && k < n && seen[k] !== i) {
          seen[k] = i;
          around[m++] = k;
        }
      }
    if (!m) continue;
    const p = i * 4;
    const r = rgba[p]!;
    const g = rgba[p + 1]!;
    const b = rgba[p + 2]!;
    explain(1 - r / 255, 1 - g / 255, 1 - b / 255, all, n);
    if (A >= 0 && B < 0 && t1 < 1) {
      // Part of colour A, the rest no white but a paler colour of A's line around it (a pale blue area beside a blue
      // one): the seam of the two, covered fully.
      let j = -1;
      for (let q = 0; q < m; q++) {
        const k = around[q]!;
        if (paler[k * n + A] && along[k * n + A]! < t1 && (j < 0 || along[k * n + A]! > along[j * n + A]!)) j = k;
      }
      if (j >= 0) {
        const at = along[j * n + A]!;
        t1 = (t1 - at) / (1 - at);
        t2 = 1 - t1;
        B = j;
        write(p, r, g, b);
        continue;
      }
    }
    if (A < 0 || (seen[A] === i && (B < 0 || seen[B] === i))) continue;
    explain(1 - r / 255, 1 - g / 255, 1 - b / 255, around, m);
    if (A >= 0) write(p, r, g, b);
  }
  return out;
}

/** {@link premultiplyParts}' labels: drawn but no area colour for sure, and not drawn (palettes have < 254 colours). */
const UNSURE = 254;
const NOTHING = 255;
/** Colours whose answers {@link premultiplyParts} keeps (a direct-mapped cache, 2^18 entries, about 2.6 MB). */
const CACHE_BITS = 18;
const CACHE = 1 << CACHE_BITS;

/**
 * The worker's request: the areas texture as a bitmap (read in the worker) or as RGBA bytes (read by the caller), and
 * the area colours of its CSV (`#rrggbb`).
 */
export interface PartsCoverRequest {
  kind: 'parts-cover';
  width: number;
  height: number;
  palette: readonly string[];
  bitmap?: ImageBitmap;
  data?: ArrayBuffer;
}
export type PartsCoverResponse = { kind: 'parts-cover'; data: ArrayBuffer } | { kind: 'parts-cover'; error: string };

export const isPartsCoverRequest = (message: unknown): message is PartsCoverRequest =>
  (message as { kind?: string } | null)?.kind === 'parts-cover';

/**
 * The worker's handler: reads a bitmap on an OffscreenCanvas (`no-canvas` where a worker has none – the caller then
 * sends the bytes) and premultiplies it with the palette (`no-palette`, `palette-mismatch`: {@link premultiplyParts}).
 */
export function handlePartsCoverMessage(request: PartsCoverRequest): PartsCoverResponse {
  try {
    const palette = request.palette.map(parseColour).filter((colour) => colour !== null);
    if (!palette.some(([r, g, b]) => partsCoverage(r, g, b) > 0)) {
      request.bitmap?.close();
      return { kind: 'parts-cover', error: 'no-palette' };
    }
    let rgba: Uint8ClampedArray;
    if (request.data) rgba = new Uint8ClampedArray(request.data);
    else if (request.bitmap && typeof OffscreenCanvas === 'function') {
      const canvas = new OffscreenCanvas(request.width, request.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(request.bitmap, 0, 0, request.width, request.height);
      request.bitmap.close();
      rgba = context.getImageData(0, 0, request.width, request.height).data;
    } else return { kind: 'parts-cover', error: 'no-canvas' };
    return {
      kind: 'parts-cover',
      data: premultiplyParts(rgba, request.width, request.height, palette).buffer as ArrayBuffer,
    };
  } catch (error) {
    return { kind: 'parts-cover', error: error instanceof Error ? error.message : String(error) };
  }
}
