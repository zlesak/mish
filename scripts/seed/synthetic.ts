// Synthetic seed files (D8, M2-14): small 3D models and pictures generated in code, so the staging-like stack and the
// e2e suite get believable content without a single real model in the repository (the user's models never enter it,
// PLAN-M2 §5). Pure and deterministic: the same call gives the same bytes, which keeps the seed idempotent and the
// unit tests exact. Node built-ins only (zlib for PNG), so `node scripts/seed/seed.ts` runs without an install step.
import { crc32, deflateSync } from 'node:zlib';

export type Rgb = readonly [number, number, number];

/** A truecolour PNG (8 bits per channel, no alpha) of `width` × `height` pixels drawn by `pixel`. */
export function png(width: number, height: number, pixel: (x: number, y: number) => Rgb): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    rows[row] = 0; // filter type: none
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      rows.set([r & 255, g & 255, b & 255], row + 1 + x * 3);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // bit depth 8, colour type 2 (RGB), deflate, no filter, no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export const pngDataUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`;

/**
 * Main texture: a colour gradient tinted by `hue` (0–1) with a darker grid, so a drawn model shows many colours (the
 * e2e scene check counts at least 50, e2e/lib/scene.ts) and the models look different from each other.
 */
export function gradientTexture(hue: number, size = 128): Buffer {
  return png(size, size, (x, y) => {
    const grid = x % 16 === 0 || y % 16 === 0 ? 0.6 : 1;
    const t = (x + y) / (2 * size);
    const channel = (offset: number) =>
      Math.round(grid * (128 + 127 * Math.sin(2 * Math.PI * (hue + offset + t * 0.5)) * (0.6 + 0.4 * (y / size))));
    return [channel(0), channel(1 / 3), channel(2 / 3)];
  });
}

/** Areas texture: horizontal bands of flat colours, top to bottom, one per area (FILE-010: colours named by the CSV). */
export function bandsTexture(colours: readonly Rgb[], size = 64): Buffer {
  return png(size, size, (_x, y) => colours[Math.min(colours.length - 1, Math.floor((y / size) * colours.length))]!);
}

export const hex = ([r, g, b]: Rgb) => `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;

/** Areas CSV (FILE-010/011: `#rrggbb;Name` per line). */
export const areasCsv = (areas: readonly { colour: Rgb; name: string }[]) =>
  `${areas.map((area) => `${hex(area.colour)};${area.name}`).join('\n')}\n`;

/**
 * A parametric surface as OBJ with texture coordinates: `surface(u, v)` for u, v in [0, 1] gives a vertex; the grid
 * has `segments` × `rings` quads, two triangles each, and UVs (u, 1 − v), so a texture's top is the surface's v = 0.
 */
export function parametricObj(
  name: string,
  surface: (u: number, v: number) => readonly [number, number, number],
  segments = 32,
  rings = 16,
): string {
  const v: string[] = [];
  const vt: string[] = [];
  const f: string[] = [];
  for (let r = 0; r <= rings; r++)
    for (let s = 0; s <= segments; s++) {
      const [x, y, z] = surface(s / segments, r / rings);
      v.push(`v ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`);
      vt.push(`vt ${(s / segments).toFixed(5)} ${(1 - r / rings).toFixed(5)}`);
    }
  for (let r = 0; r < rings; r++)
    for (let s = 0; s < segments; s++) {
      const a = r * (segments + 1) + s + 1;
      const b = a + segments + 1;
      f.push(`f ${a}/${a} ${b}/${b} ${a + 1}/${a + 1}`, `f ${b}/${b} ${b + 1}/${b + 1} ${a + 1}/${a + 1}`);
    }
  return [`# MISH seed: synthetic ${name} (scripts/seed)`, `o ${name}`, ...v, ...vt, ...f, ''].join('\n');
}

const TAU = 2 * Math.PI;

/** Unit sphere, poles on the y axis. */
export const sphere = (u: number, v: number) =>
  [
    -Math.cos(TAU * u) * Math.sin(Math.PI * v),
    Math.cos(Math.PI * v),
    Math.sin(TAU * u) * Math.sin(Math.PI * v),
  ] as const;

/** Cylinder of radius 0.5 and height 2 (an open tube: a long bone's shaft, schematically). */
export const cylinder = (u: number, v: number) =>
  [0.5 * Math.cos(TAU * u), 1 - 2 * v, 0.5 * Math.sin(TAU * u)] as const;

/** Torus with radii 0.7 and 0.3, around the y axis. */
export const torus = (u: number, v: number) => {
  const ring = 0.7 + 0.3 * Math.cos(TAU * v);
  return [ring * Math.cos(TAU * u), 0.3 * Math.sin(TAU * v), ring * Math.sin(TAU * u)] as const;
};
