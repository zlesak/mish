// The schematic right femur of the landing page's stage (#853): geometry only, written from general anatomy. Signed
// distance fields joined smoothly, meshed by surface nets; the areas, the surface shading and the places of the labels
// are computed from the same shapes. Nothing is measured or taken from a scan. Deterministic, Node built-ins only.
//
// Units are centimetres. A RIGHT bone in anatomical position, seen from the front at +z: +x is medial (towards the
// patient's midline, where the head points), -x lateral, +y up.
import { crc32, deflateSync } from 'node:zlib';

export type Vec3 = [number, number, number];
type Field = (x: number, y: number, z: number) => number;

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => mul(a, 1 / (len(a) || 1));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// ---------------------------------------------------------------------------------------------- distance fields

const smin = (a: number, b: number, k: number) => {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return b + (a - b) * h - k * h * (1 - h);
};
/** `a` with `b` carved out of it, the edge rounded by `k`. */
const carve = (a: number, b: number, k: number) => -smin(-a, b, k);

const sphere = (p: Vec3, c: Vec3, r: number) => len(sub(p, c)) - r;
/** An ellipsoid turned by `tilt` radians about the z axis (positive: the top goes to -x). */
const ellipsoid = (p: Vec3, c: Vec3, r: Vec3, tilt = 0) => {
  const [x, y, z] = sub(p, c);
  const u = x * Math.cos(tilt) + y * Math.sin(tilt);
  const v = -x * Math.sin(tilt) + y * Math.cos(tilt);
  const k0 = Math.hypot(u / r[0], v / r[1], z / r[2]);
  const k1 = Math.hypot(u / r[0] ** 2, v / r[1] ** 2, z / r[2] ** 2);
  return k1 ? (k0 * (k0 - 1)) / k1 : -Math.min(...r);
};

/** A tube of varying radius along points; also how far along it the nearest place is (0–1 per segment, summed). */
interface Tube {
  readonly points: readonly Vec3[];
  readonly radii: readonly number[];
}
const tube = (p: Vec3, { points, radii }: Tube): number => {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const ab = sub(points[i + 1]!, a);
    const h = clamp(dot(sub(p, a), ab) / dot(ab, ab), 0, 1);
    best = Math.min(best, len(sub(p, add(a, mul(ab, h)))) - (radii[i]! + (radii[i + 1]! - radii[i]!) * h));
  }
  return best;
};

/** A smooth curve through control rows `[y, ...values]` (cubic Hermite), so the shaft has no kink. */
function curve(rows: readonly (readonly number[])[], y: number, column: number): number {
  const at = (i: number) => rows[clamp(i, 0, rows.length - 1)]!;
  let i = 0;
  while (i < rows.length - 2 && y > at(i + 1)[0]!) i++;
  const [a, b] = [at(i), at(i + 1)];
  const span = b[0]! - a[0]!;
  const t = clamp((y - a[0]!) / span, 0, 1);
  const slope = (j: number) => (at(j + 1)[column]! - at(j - 1)[column]!) / (at(j + 1)[0]! - at(j - 1)[0]! || 1);
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * a[column]! +
    (t3 - 2 * t2 + t) * span * slope(i) +
    (-2 * t3 + 3 * t2) * b[column]! +
    (t3 - t2) * span * slope(i + 1)
  );
}

// ---------------------------------------------------------------------------------------------------- the bone

/**
 * The shaft: `[height, centre x, centre z, half width, half depth]`. It leans towards the midline on the way to the knee,
 * bows forwards, is narrowest near the middle and widens into the two ends.
 */
const SHAFT = [
  [2.8, 0.05, -0.3, 2.9, 1.7],
  [5.5, -0.1, -0.05, 3.0, 2.1],
  [9, -0.6, 0.35, 2.2, 1.65],
  [14, -1.35, 0.85, 1.55, 1.38],
  [21, -2.5, 1.15, 1.34, 1.36],
  [28, -3.7, 0.85, 1.45, 1.42],
  [33, -4.6, 0.3, 1.75, 1.6],
  [36, -5.1, 0, 2.05, 1.75],
  [38.2, -5.45, -0.15, 1.7, 1.55],
] as const;
const SHAFT_LOW = SHAFT[0][0];
const SHAFT_HIGH = SHAFT[SHAFT.length - 1]![0];

export const shaftAt = (y: number) => {
  const h = clamp(y, SHAFT_LOW, SHAFT_HIGH);
  return { x: curve(SHAFT, h, 1), z: curve(SHAFT, h, 2), a: curve(SHAFT, h, 3), b: curve(SHAFT, h, 4) };
};
const shaftField = ([x, y, z]: Vec3) => {
  const s = shaftAt(y);
  const flat = (Math.hypot((x - s.x) / s.a, (z - s.z) / s.b) - 1) * Math.min(s.a, s.b);
  const over = Math.max(SHAFT_LOW - y, y - SHAFT_HIGH, 0);
  return over ? Math.hypot(Math.max(flat, 0), over) + Math.min(flat, 0) : flat;
};

/** Where the neck starts in the shaft, and the centre of the head: 125 degrees to the shaft, turned a little forwards. */
const NECK_BASE: Vec3 = [-5.1, 36.6, -0.1];
export const HEAD_CENTRE: Vec3 = [-0.25, 41.55, 1.05];
const HEAD_RADIUS = 2.35;
const NECK_VECTOR = sub(HEAD_CENTRE, NECK_BASE);
const NECK_LENGTH = len(NECK_VECTOR);
const NECK_AXIS = norm(NECK_VECTOR);
const NECK: Tube = {
  points: [NECK_BASE, add(NECK_BASE, mul(NECK_AXIS, NECK_LENGTH * 0.62)), HEAD_CENTRE],
  radii: [2.25, 1.62, 1.72],
};
/** The pit of the head's ligament, on the medial side a little below and behind. */
const FOVEA: Vec3 = add(HEAD_CENTRE, mul(norm([0.9, -0.25, -0.3]), HEAD_RADIUS + 0.2));
const FOVEA_RADIUS = 0.62;

const trochanterMajor = (p: Vec3) =>
  smin(
    ellipsoid(p, [-6.2, 38.0, -0.35], [1.7, 3.1, 2.2], -0.1),
    ellipsoid(p, [-5.75, 40.4, -0.95], [1.35, 1.7, 1.35], -0.35),
    0.7,
  );
/** The pit on the medial side of the greater trochanter, behind the neck. */
const TROCHANTERIC_FOSSA: Vec3 = [-4.35, 40.1, -1.35];
const FOSSA_RADIUS = 0.95;
/** A blunt cone, medial and behind, below the neck. */
const LESSER: Tube = {
  points: [
    [-4.45, 33.6, -0.45],
    [-2.75, 33.3, -2.0],
  ],
  radii: [1.45, 0.68],
};

// The condyles project well behind the shaft.
const MEDIAL_CONDYLE: Vec3 = [1.95, 2.55, -1.45];
const LATERAL_CONDYLE: Vec3 = [-2.1, 2.55, -1.2];
const condyleMedial = (p: Vec3) => ellipsoid(p, MEDIAL_CONDYLE, [1.6, 2.55, 3.55]);
const condyleLateral = (p: Vec3) => ellipsoid(p, LATERAL_CONDYLE, [1.7, 2.55, 3.4]);
/** The notch between the condyles, open behind and below. */
const NOTCH: Tube = {
  points: [
    [-0.15, -0.4, -5.0],
    [-0.15, 0.8, -2.3],
    [-0.15, 2.0, -0.4],
  ],
  radii: [1.45, 1.3, 0.8],
};
export const EPICONDYLE_MEDIAL: Vec3 = [3.3, 3.9, -0.55];
export const EPICONDYLE_LATERAL: Vec3 = [-3.45, 3.7, -0.4];
const epicondyle = (p: Vec3, c: Vec3) => ellipsoid(p, c, [0.75, 1.15, 1.0]);
/** The groove the kneecap glides in; its lateral lip stands higher. */
const GROOVE: Tube = {
  points: [
    [-0.15, 0, 3.55],
    [-0.25, 3.2, 3.5],
    [-0.45, 6.3, 3.25],
  ],
  radii: [1.25, 1.15, 0.75],
};

const lowerEnd = (p: Vec3) => {
  let d = smin(condyleMedial(p), condyleLateral(p), 0.5);
  d = smin(d, ellipsoid(p, [-0.1, 3.3, 0.55], [2.75, 2.85, 1.75]), 0.7);
  d = smin(d, ellipsoid(p, [-1.55, 3.3, 1.35], [1.25, 2.5, 1.25]), 0.6);
  return d;
};

/** The bone without its ridges: what the ridges are laid on. */
function body(p: Vec3): number {
  let d = smin(shaftField(p), tube(p, NECK), 1.1);
  d = smin(d, sphere(p, HEAD_CENTRE, HEAD_RADIUS), 0.22);
  d = smin(d, trochanterMajor(p), 0.7);
  d = smin(d, tube(p, LESSER), 0.45);
  d = carve(d, sphere(p, TROCHANTERIC_FOSSA, FOSSA_RADIUS), 0.3);
  d = carve(d, sphere(p, FOVEA, FOVEA_RADIUS), 0.12);
  d = smin(d, lowerEnd(p), 1.5);
  d = smin(d, epicondyle(p, EPICONDYLE_MEDIAL), 0.6);
  d = smin(d, epicondyle(p, EPICONDYLE_LATERAL), 0.6);
  d = carve(d, tube(p, NOTCH), 0.35);
  d = carve(d, tube(p, GROOVE), 0.7);
  // The flat popliteal surface: the back of the lower shaft, cut level above the condyles.
  // Towards the condyles the cut runs off backwards, so that it ends without a step.
  const level = -1.3 + 0.1 * (p[1] - 7) - 0.45 * Math.max(7.6 - p[1], 0) ** 2;
  d = carve(d, Math.max(p[2] - level, p[1] - 14.5), 0.9);
  return d;
}

/** The surface seen from the front (`side` 1) or the back (-1) at a place of the frontal plane. */
function surfaceZ(x: number, y: number, side: 1 | -1): number {
  let outside: number = side * 9;
  let inside: number | null = null;
  for (let z = outside; side * z > -6; z -= side * 0.1) {
    if (body([x, y, z]) < 0) {
      inside = z;
      break;
    }
    outside = z;
  }
  if (inside === null) throw new Error(`no surface at ${x}, ${y}`);
  for (let i = 0; i < 20; i++) {
    const middle: number = (outside + inside) / 2;
    if (body([x, y, middle]) < 0) inside = middle;
    else outside = middle;
  }
  return outside;
}

/** A raised line along places `[x, y]` of one side; `height` is how far it stands out. */
function ridge(side: 1 | -1, height: number, places: readonly (readonly [number, number, number])[]): Tube {
  const dense: [number, number, number][] = [];
  for (let i = 0; i + 1 < places.length; i++) {
    const [a, b] = [places[i]!, places[i + 1]!];
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.9));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      dense.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  dense.push([...places[places.length - 1]!]);
  return {
    points: dense.map(([x, y, radius]) => {
      const z = surfaceZ(x, y, side);
      return [x, y, z - side * (radius - height)];
    }),
    radii: dense.map(([, , radius]) => radius),
  };
}

const near = (y: number, offset: number) => shaftAt(y).x + offset;
/** The raised lines, by the name of the area. */
export const RIDGES: Readonly<Record<string, Tube>> = {
  'linea intertrochanterica': ridge(1, 0.17, [
    [-6.0, 39.3, 0.55],
    [-5.1, 37.3, 0.6],
    [-4.3, 35.4, 0.6],
    [-3.85, 33.6, 0.45],
    // On below the lesser trochanter, towards the medial side.
    [-3.4, 32.3, 0.42],
    [-3.05, 31.4, 0.36],
  ]),
  'crista intertrochanterica': ridge(-1, 0.38, [
    [-5.9, 39.9, 0.8],
    [-5.0, 37.6, 0.95],
    [-4.15, 35.4, 0.85],
    [-3.6, 34.0, 0.65],
  ]),
  'tuberositas glutealis': ridge(-1, 0.2, [
    [-6.0, 34.4, 0.55],
    [-5.45, 32.0, 0.75],
    [near(29.3, -0.65), 29.3, 0.5],
  ]),
  'linea pectinea': ridge(-1, 0.18, [
    [-3.55, 32.0, 0.45],
    [near(30.2, 0.95), 30.2, 0.45],
    [near(27.8, 0.6), 27.8, 0.45],
  ]),
  'labium mediale lineae asperae': ridge(-1, 0.3, [
    [near(28, 0.42), 28, 0.48],
    [near(21, 0.48), 21, 0.5],
    [near(14.6, 0.6), 14.6, 0.48],
  ]),
  'labium laterale lineae asperae': ridge(-1, 0.3, [
    [near(29.3, -0.55), 29.3, 0.5],
    [near(21, -0.48), 21, 0.5],
    [near(14.6, -0.6), 14.6, 0.48],
  ]),
  'linea supracondylaris medialis': ridge(-1, 0.18, [
    [near(14.6, 0.6), 14.6, 0.5],
    [near(10.5, 1.45), 10.5, 0.5],
    [2.35, 6.6, 0.45],
  ]),
  'linea supracondylaris lateralis': ridge(-1, 0.22, [
    [near(14.6, -0.6), 14.6, 0.5],
    [near(10.5, -1.5), 10.5, 0.55],
    [-2.5, 6.6, 0.5],
  ]),
};

export const femurField: Field = (x, y, z) => {
  const p: Vec3 = [x, y, z];
  let d = body(p);
  for (const line of Object.values(RIDGES)) d = smin(d, tube(p, line), 0.45);
  return d;
};

// ---------------------------------------------------------------------------------------------------- the areas

/** Every area with its colour in the areas texture (at least 9 apart in a channel: the viewer's tolerance is 8). */
export const AREAS: readonly (readonly [string, string])[] = [
  ['caput femoris', '#e6194b'],
  ['collum femoris', '#f58231'],
  ['trochanter major', '#3cb44b'],
  ['trochanter minor', '#4363d8'],
  ['fossa trochanterica', '#800000'],
  ['linea intertrochanterica', '#ffe119'],
  ['crista intertrochanterica', '#911eb4'],
  ['corpus femoris', '#a9a9a9'],
  ['tuberositas glutealis', '#9a6324'],
  ['linea pectinea', '#f032e6'],
  ['labium mediale lineae asperae', '#000075'],
  ['labium laterale lineae asperae', '#bfef45'],
  ['linea supracondylaris medialis', '#469990'],
  ['linea supracondylaris lateralis', '#dcbeff'],
  ['facies poplitea', '#fabed4'],
  ['condylus medialis', '#42d4f4'],
  ['condylus lateralis', '#808000'],
  ['epicondylus medialis', '#ffd8b1'],
  ['epicondylus lateralis', '#aaffc3'],
  ['fossa intercondylaris', '#303030'],
  ['facies patellaris', '#2f6bff'],
];
const AREA = new Map(AREAS.map(([name], index) => [name, index]));
const area = (name: string) => AREA.get(name)!;

/** The area of a surface point with the surface's normal there. */
function classify(p: Vec3, n: Vec3): number {
  const [x, y, z] = p;
  if (sphere(p, TROCHANTERIC_FOSSA, FOSSA_RADIUS) < 0.3) return area('fossa trochanterica');
  let line: string | null = null;
  let closest = 0.12;
  for (const [name, path] of Object.entries(RIDGES)) {
    const d = tube(p, path);
    if (d < closest) {
      closest = d;
      line = name;
    }
  }
  if (line) return area(line);
  if (y > 30) {
    const fromNeck = dot(sub(p, NECK_BASE), NECK_AXIS);
    if (sphere(p, HEAD_CENTRE, HEAD_RADIUS) < 0.12 && dot(sub(p, HEAD_CENTRE), NECK_AXIS) > -1.25)
      return area('caput femoris');
    if (tube(p, LESSER) < 0.22) return area('trochanter minor');
    if (trochanterMajor(p) < 0.22) return area('trochanter major');
    if (fromNeck > 1.7 && tube(p, NECK) < 0.45) return area('collum femoris');
    return area('corpus femoris');
  }
  if (y < 8) {
    if (tube(p, NOTCH) < 0.32 && z < 0.6 && y < 3.4) return area('fossa intercondylaris');
    if (epicondyle(p, EPICONDYLE_MEDIAL) < 0.3 && n[0] > 0.35) return area('epicondylus medialis');
    if (epicondyle(p, EPICONDYLE_LATERAL) < 0.3 && n[0] < -0.35) return area('epicondylus lateralis');
    // The front of the lower end between the condyles, further out on the lateral side.
    // Its border is rounded, reaches higher on the lateral side and ends above the lowest edge.
    const rise = y > 3 ? (y - 3) / (3.5 - 0.3 * x) : (3 - y) / 1.75;
    if (z > 0.7 && n[2] > 0.15 && ((x + 0.45) / 2.6) ** 2 + rise ** 2 < 1) return area('facies patellaris');
    if (y < 5.3) return area(x > -0.15 ? 'condylus medialis' : 'condylus lateralis');
  }
  if (y < 14.6 && z < shaftAt(y).z && n[2] < -0.5) {
    const s = shaftAt(y);
    const half = curve(
      [
        [5, 2.4],
        [6.4, 2.45],
        [10.5, 1.5],
        [14.6, 0.6],
      ],
      y,
      1,
    );
    if (Math.abs(x - s.x * clamp((y - 5) / 5, 0, 1)) < half) return area('facies poplitea');
  }
  if (y < 5.3) return area(x > -0.15 ? 'condylus medialis' : 'condylus lateralis');
  return area('corpus femoris');
}

// ---------------------------------------------------------------------------------------------------- the mesh

export interface Mesh {
  positions: Vec3[];
  normals: Vec3[];
  triangles: [number, number, number][];
}

const LOW: Vec3 = [-8.8, -1.2, -5.8];
const HIGH: Vec3 = [5.4, 45.4, 4.8];

const gradient = (f: Field, [x, y, z]: Vec3, e = 0.04): Vec3 => [
  (f(x + e, y, z) - f(x - e, y, z)) / (2 * e),
  (f(x, y + e, z) - f(x, y - e, z)) / (2 * e),
  (f(x, y, z + e) - f(x, y, z - e)) / (2 * e),
];

/** Surface nets on a grid of `step`, the vertices then moved onto the surface. */
export function surfaceNets(f: Field, step: number): Mesh {
  const size = [0, 1, 2].map((i) => Math.ceil((HIGH[i]! - LOW[i]!) / step) + 1) as Vec3;
  const [X, Y, Z] = size;
  const id = (i: number, j: number, k: number) => i + X * (j + Y * k);
  const value = new Float32Array(X * Y * Z);
  for (let k = 0; k < Z; k++)
    for (let j = 0; j < Y; j++)
      for (let i = 0; i < X; i++) value[id(i, j, k)] = f(LOW[0] + i * step, LOW[1] + j * step, LOW[2] + k * step);
  const edges: [number, number][] = [];
  for (let a = 0; a < 8; a++) for (let bit = 1; bit < 8; bit <<= 1) if (!(a & bit)) edges.push([a, a | bit]);
  const vertex = new Int32Array(X * Y * Z).fill(-1);
  const positions: Vec3[] = [];
  const corner = new Array<number>(8);
  for (let k = 0; k < Z - 1; k++)
    for (let j = 0; j < Y - 1; j++)
      for (let i = 0; i < X - 1; i++) {
        let inside = 0;
        for (let a = 0; a < 8; a++) {
          corner[a] = value[id(i + (a & 1), j + ((a >> 1) & 1), k + ((a >> 2) & 1))]!;
          if (corner[a]! < 0) inside++;
        }
        if (inside === 0 || inside === 8) continue;
        const sum: Vec3 = [0, 0, 0];
        let count = 0;
        for (const [a, b] of edges) {
          if (corner[a]! < 0 === corner[b]! < 0) continue;
          const t = corner[a]! / (corner[a]! - corner[b]!);
          for (let axis = 0; axis < 3; axis++)
            sum[axis]! += ((a >> axis) & 1) + (((b >> axis) & 1) - ((a >> axis) & 1)) * t;
          count++;
        }
        vertex[id(i, j, k)] = positions.length;
        positions.push([
          LOW[0] + (i + sum[0] / count) * step,
          LOW[1] + (j + sum[1] / count) * step,
          LOW[2] + (k + sum[2] / count) * step,
        ]);
      }
  const triangles: Mesh['triangles'] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) throw new Error('the surface leaves the grid');
    if (flip) triangles.push([a, c, b], [b, c, d]);
    else triangles.push([a, b, c], [b, d, c]);
  };
  const at = (i: number, j: number, k: number) => vertex[id(i, j, k)]!;
  for (let k = 1; k < Z - 1; k++)
    for (let j = 1; j < Y - 1; j++)
      for (let i = 1; i < X - 1; i++) {
        const a = value[id(i, j, k)]! < 0;
        if (a !== value[id(i + 1, j, k)]! < 0)
          quad(at(i, j - 1, k - 1), at(i, j, k - 1), at(i, j - 1, k), at(i, j, k), !a);
        if (a !== value[id(i, j + 1, k)]! < 0)
          quad(at(i - 1, j, k - 1), at(i, j, k - 1), at(i - 1, j, k), at(i, j, k), a);
        if (a !== value[id(i, j, k + 1)]! < 0)
          quad(at(i - 1, j - 1, k), at(i, j - 1, k), at(i - 1, j, k), at(i, j, k), !a);
      }
  const normals = positions.map((p) => {
    for (let pass = 0; pass < 2; pass++) {
      const g = gradient(f, p);
      const move = clamp(f(...p) / (dot(g, g) || 1), -step / 3, step / 3);
      for (let axis = 0; axis < 3; axis++) p[axis]! -= g[axis]! * move;
    }
    return norm(gradient(f, p));
  });
  // Outwards: the triangles turn the way the normals point.
  let agree = 0;
  for (const [a, b, c] of triangles) {
    const face = cross(sub(positions[b]!, positions[a]!), sub(positions[c]!, positions[a]!));
    agree += Math.sign(dot(face, normals[a]!));
  }
  if (agree < 0) for (const t of triangles) [t[1], t[2]] = [t[2], t[1]];
  return { positions, normals, triangles };
}

const neighboursOf = (mesh: Mesh): number[][] => {
  const sets = mesh.positions.map(() => new Set<number>());
  for (const [a, b, c] of mesh.triangles) {
    sets[a]!.add(b).add(c);
    sets[b]!.add(a).add(c);
    sets[c]!.add(a).add(b);
  }
  return sets.map((set) => [...set]);
};

/** Connected groups of the vertices for which `key` is the same. */
function parts(neighbours: readonly number[][], key: (vertex: number) => number): number[][] {
  const seen = new Uint8Array(neighbours.length);
  const groups: number[][] = [];
  for (let start = 0; start < neighbours.length; start++) {
    if (seen[start]) continue;
    const group = [start];
    seen[start] = 1;
    for (let i = 0; i < group.length; i++)
      for (const next of neighbours[group[i]!]!)
        if (!seen[next] && key(next) === key(start)) {
          seen[next] = 1;
          group.push(next);
        }
    groups.push(group);
  }
  return groups;
}

/** The area of each vertex: every area one piece, the smaller islands given to what surrounds them. */
function labelVertices(mesh: Mesh, neighbours: readonly number[][]): number[] {
  const labels = mesh.positions.map((p, i) => classify(p, mesh.normals[i]!));
  for (let pass = 0; pass < 8; pass++) {
    const largest = new Map<number, number[]>();
    const groups = parts(neighbours, (v) => labels[v]!);
    for (const group of groups) {
      const label = labels[group[0]!]!;
      if ((largest.get(label)?.length ?? 0) < group.length) largest.set(label, group);
    }
    const islands = groups.filter((group) => largest.get(labels[group[0]!]!) !== group);
    if (!islands.length) return labels;
    for (const island of islands) {
      const own = labels[island[0]!]!;
      const around = new Map<number, number>();
      for (const v of island)
        for (const next of neighbours[v]!)
          if (labels[next] !== own) around.set(labels[next]!, (around.get(labels[next]!) ?? 0) + 1);
      const winner = [...around].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
      if (winner !== undefined) for (const v of island) labels[v] = winner;
    }
  }
  throw new Error('the areas did not come to one piece each');
}

export type Spot = readonly [Vec3, Vec3];

/** Further ways a label place faces, where a question of the quiz looks at the area from aside. */
const OBLIQUE: Readonly<Record<string, readonly Vec3[]>> = {
  'trochanter major': [[0.35, 0.15, -0.92]],
  'trochanter minor': [[0.4, 0.1, -0.91]],
  'epicondylus medialis': [[0.55, 0, 0.83]],
  'epicondylus lateralis': [[-0.55, 0, 0.83]],
};

/** For each area: places deep inside it that face different ways, the overall deepest one first. */
function spotsOf(mesh: Mesh, neighbours: readonly number[][], labels: readonly number[]): Spot[][] {
  const depth = mesh.positions.map(() => Infinity);
  const queue: number[] = [];
  neighbours.forEach((list, v) => {
    if (list.some((next) => labels[next] !== labels[v])) {
      depth[v] = 0;
      queue.push(v);
    }
  });
  for (let i = 0; i < queue.length; i++) {
    const v = queue[i]!;
    for (const next of neighbours[v]!) {
      const d = depth[v]! + len(sub(mesh.positions[v]!, mesh.positions[next]!));
      if (d < depth[next]! - 1e-6 && labels[next] === labels[v]) {
        depth[next] = d;
        queue.push(next);
      }
    }
  }
  const round = (p: Vec3) => p.map((c) => Math.round(c * 1000) / 1000) as Vec3;
  return AREAS.map((_, label) => {
    const own = labels.flatMap((l, v) => (l === label ? [v] : []));
    const middle = mul(
      own.reduce<Vec3>((sum, v) => add(sum, mesh.positions[v]!), [0, 0, 0]),
      1 / own.length,
    );
    const best = (score: (v: number) => number) => own.reduce((a, b) => (score(b) > score(a) ? b : a));
    // Deep inside, and of equally deep places the one nearest the middle of the area.
    const value = (v: number) => Math.min(depth[v]!, 1.5) - 0.08 * len(sub(mesh.positions[v]!, middle));
    const chosen = [best(value)];
    const differs = (v: number) => chosen.every((c) => dot(mesh.normals[c]!, mesh.normals[v]!) < 0.8);
    const take = (direction: Vec3, wanted: (v: number) => boolean) => {
      const fits = (i: number) => dot(mesh.normals[i]!, direction) > 0.75 && wanted(i);
      // Not on the border itself: it is smoothed in the texture and may run beside the vertex.
      const v = best((i) => (depth[i]! > 0 && fits(i) ? 10 + value(i) : 0));
      if (fits(v) && differs(v)) chosen.push(v);
    };
    for (const direction of [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
    ] as Vec3[])
      take(direction, () => true);
    // Aside: the nearest to the way asked among those unlike the places already there.
    for (const direction of OBLIQUE[AREAS[label]![0]] ?? []) take(direction, differs);
    return chosen.map((v) => [round(mesh.positions[v]!), round(mesh.normals[v]!)] as const);
  });
}

// ------------------------------------------------------------------------------------------------- the textures

const TEXTURE = 1024;

interface Unwrapped {
  /** For each new vertex: the mesh vertex it copies and its place in the texture, in texels. */
  source: number[];
  uv: [number, number][];
  triangles: [number, number, number][];
}

/** Charts: connected triangles that face the same way, projected flat and packed in rows. */
function unwrap(mesh: Mesh): Unwrapped {
  const facing = mesh.triangles.map(([a, b, c]) => {
    const n = add(add(mesh.normals[a]!, mesh.normals[b]!), mesh.normals[c]!);
    const axis = [0, 1, 2].reduce((best, i) => (Math.abs(n[i]!) > Math.abs(n[best]!) ? i : best), 0);
    return axis * 2 + (n[axis]! < 0 ? 1 : 0);
  });
  const byEdge = new Map<string, number[]>();
  const edgesOf = (t: number) => {
    const [a, b, c] = mesh.triangles[t]!;
    return [
      [a, b],
      [b, c],
      [c, a],
    ].map(([p, q]) => (p! < q! ? `${p}_${q}` : `${q}_${p}`));
  };
  mesh.triangles.forEach((_, t) => {
    for (const edge of edgesOf(t)) byEdge.set(edge, [...(byEdge.get(edge) ?? []), t]);
  });
  const chart = new Int32Array(mesh.triangles.length).fill(-1);
  const charts: number[][] = [];
  for (let start = 0; start < mesh.triangles.length; start++) {
    if (chart[start]! >= 0) continue;
    const list = [start];
    chart[start] = charts.length;
    for (let i = 0; i < list.length; i++)
      for (const edge of edgesOf(list[i]!))
        for (const next of byEdge.get(edge)!)
          if (chart[next]! < 0 && facing[next] === facing[start]) {
            chart[next] = charts.length;
            list.push(next);
          }
    charts.push(list);
  }
  const flat = charts.map((list) => {
    const axis = facing[list[0]!]! >> 1;
    const [u, v] = axis === 0 ? [2, 1] : axis === 1 ? [0, 2] : [0, 1];
    const vertices = [...new Set(list.flatMap((t) => mesh.triangles[t]!))];
    const points = vertices.map((i) => [mesh.positions[i]![u]!, mesh.positions[i]![v]!] as const);
    const min = [Math.min(...points.map((p) => p[0])), Math.min(...points.map((p) => p[1]))] as const;
    const max = [Math.max(...points.map((p) => p[0])), Math.max(...points.map((p) => p[1]))] as const;
    return { list, vertices, points, min, width: max[0] - min[0], height: max[1] - min[1] };
  });
  const order = flat.map((_, i) => i).sort((a, b) => flat[b]!.height - flat[a]!.height || a - b);
  const PAD = 3;
  const pack = (scale: number) => {
    const places: [number, number][] = [];
    let x = 0;
    let y = 0;
    let row = 0;
    for (const i of order) {
      const w = Math.ceil(flat[i]!.width * scale) + 2 * PAD;
      const h = Math.ceil(flat[i]!.height * scale) + 2 * PAD;
      if (x + w > TEXTURE) {
        x = 0;
        y += row;
        row = 0;
      }
      if (w > TEXTURE || y + h > TEXTURE) return null;
      places[i] = [x + PAD, y + PAD];
      x += w;
      row = Math.max(row, h);
    }
    return places;
  };
  let scale = 40;
  let places = pack(scale);
  while (!places) places = pack((scale *= 0.96));
  const out: Unwrapped = { source: [], uv: [], triangles: [] };
  flat.forEach(({ list, vertices, points, min }, i) => {
    const index = new Map<number, number>();
    vertices.forEach((v, n) => {
      index.set(v, out.source.length);
      out.source.push(v);
      out.uv.push([
        places![i]![0] + (points[n]![0] - min[0]) * scale,
        places![i]![1] + (points[n]![1] - min[1]) * scale,
      ]);
    });
    for (const t of list) out.triangles.push(mesh.triangles[t]!.map((v) => index.get(v)!) as [number, number, number]);
  });
  return out;
}

/** How open the surface is at a point: 1 free, less in a pit or a groove. */
function openness(p: Vec3, n: Vec3): number {
  let hidden = 0;
  for (const [distance, weight] of [
    [0.25, 1.1],
    [0.6, 0.6],
    [1.3, 0.25],
  ] as const) {
    const q = add(p, mul(n, distance));
    hidden += (weight * clamp(distance - femurField(...q), 0, distance)) / distance;
  }
  return clamp(1 - 0.62 * hidden, 0, 1);
}

/** 0–127 bone, 128–255 the smoother joint surfaces; each from shadow to light. */
export const surfacePalette = (): [number, number, number][] =>
  Array.from({ length: 256 }, (_, i) => {
    const t = (i % 128) / 127;
    const [dark, light] =
      i < 128
        ? ([
            [112, 88, 58],
            [233, 219, 188],
          ] as const)
        : ([
            [118, 118, 112],
            [240, 240, 232],
          ] as const);
    return dark.map((c, channel) => Math.round(c + (light[channel]! - c) * t)) as [number, number, number];
  });

/**
 * How much a surface point is joint surface, above zero it is: the head and the patellar surface whole, of the condyles
 * what meets the shin bone below and behind, not their side faces.
 */
function jointness([x, y, z]: Vec3, [nx, ny]: Vec3, label: number): number {
  if (label === area('caput femoris') || label === area('facies patellaris')) return 1;
  if (label !== area('condylus medialis') && label !== area('condylus lateralis')) return -1;
  // Above the notch, behind, the two condyles are apart and bone lies between them.
  const between = z < 0 && y > 2 ? Math.abs(x + 0.15) - 0.75 : 1;
  // Behind it ends where the condyles turn over at the top, not again on the shaft above them.
  const top = Math.min(5.15, 4.1 + 0.7 * Math.max(0, z + 1.5));
  return clamp(4 * Math.min(0.66 - Math.abs(nx), 0.6 - ny, 0.8 * (top - y), between), -1, 1);
}

/** Each vertex's share in the areas around it, so that a border runs smoothly and not from vertex to vertex. */
const soften = (neighbours: readonly number[][], labels: readonly number[]) =>
  neighbours.map((list, v) => {
    const shares = new Map([[labels[v]!, 1]]);
    for (const next of list) shares.set(labels[next]!, (shares.get(labels[next]!) ?? 0) + 1.2 / list.length);
    return shares;
  });

/** Draws both textures from the charts, then spreads the drawn texels over the whole picture. */
function paint(mesh: Mesh, neighbours: readonly number[][], unwrapped: Unwrapped, labels: readonly number[]) {
  const areas = new Uint8Array(TEXTURE * TEXTURE).fill(255);
  const surface = new Uint8Array(TEXTURE * TEXTURE);
  const open = mesh.positions.map((p, i) => openness(p, mesh.normals[i]!));
  const joint = mesh.positions.map((p, i) => jointness(p, mesh.normals[i]!, labels[i]!));
  const shares = soften(neighbours, labels);
  for (const triangle of unwrapped.triangles) {
    const [a, b, c] = triangle.map((i) => unwrapped.uv[i]!) as [[number, number], [number, number], [number, number]];
    const [va, vb, vc] = triangle.map((i) => unwrapped.source[i]!) as [number, number, number];
    const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(det) < 1e-9) continue;
    const x0 = Math.floor(Math.min(a[0], b[0], c[0]) - 1);
    const x1 = Math.ceil(Math.max(a[0], b[0], c[0]) + 1);
    const y0 = Math.floor(Math.min(a[1], b[1], c[1]) - 1);
    const y1 = Math.ceil(Math.max(a[1], b[1], c[1]) + 1);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const wa = ((b[1] - c[1]) * (x + 0.5 - c[0]) + (c[0] - b[0]) * (y + 0.5 - c[1])) / det;
        const wb = ((c[1] - a[1]) * (x + 0.5 - c[0]) + (a[0] - c[0]) * (y + 0.5 - c[1])) / det;
        const wc = 1 - wa - wb;
        const outside = -Math.min(wa, wb, wc);
        if (outside > 0.12) continue;
        const at = y * TEXTURE + x;
        // A texel inside a triangle is never overwritten by the margin of its neighbour.
        if (outside > 1e-6 && areas[at] !== 255) continue;
        // Borders run between the vertices: the area with the most weight wins.
        const weights = new Map<number, number>();
        for (const [v, w] of [
          [va, wa],
          [vb, wb],
          [vc, wc],
        ] as const)
          for (const [other, share] of shares[v]!) weights.set(other, (weights.get(other) ?? 0) + w * share);
        const label = [...weights].reduce((best, next) => (next[1] > best[1] ? next : best))[0];
        areas[at] = label;
        const light = clamp(open[va]! * wa + open[vb]! * wb + open[vc]! * wc, 0, 1);
        surface[at] = Math.round(light * 127) + (joint[va]! * wa + joint[vb]! * wb + joint[vc]! * wc > 0 ? 128 : 0);
      }
  }
  // Every other texel takes its nearest drawn one (no seams where the sampling crosses the edge of a chart).
  const queue: number[] = [];
  for (let at = 0; at < areas.length; at++) if (areas[at] !== 255) queue.push(at);
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]!;
    const x = at % TEXTURE;
    for (const next of [x ? at - 1 : -1, x < TEXTURE - 1 ? at + 1 : -1, at - TEXTURE, at + TEXTURE]) {
      if (next < 0 || next >= areas.length || areas[next] !== 255) continue;
      areas[next] = areas[at]!;
      surface[next] = surface[at]!;
      queue.push(next);
    }
  }
  return { areas, surface };
}

/** A palette PNG; every row filtered against the one above it. */
function palettePng(pixels: Uint8Array, palette: readonly (readonly [number, number, number])[]): Buffer {
  const rows = Buffer.alloc((TEXTURE + 1) * TEXTURE);
  for (let y = 0; y < TEXTURE; y++) {
    const row = y * (TEXTURE + 1);
    rows[row] = 2;
    for (let x = 0; x < TEXTURE; x++)
      rows[row + 1 + x] = (pixels[y * TEXTURE + x]! - (y ? pixels[(y - 1) * TEXTURE + x]! : 0)) & 255;
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(TEXTURE, 0);
  header.writeUInt32BE(TEXTURE, 4);
  header.set([8, 3, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('PLTE', Buffer.from(palette.flat())),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ----------------------------------------------------------------------------------------------------- the file

/** A GLB with float positions, normals in bytes and texture coordinates in shorts, centred on its own box. */
function glb(mesh: Mesh, unwrapped: Unwrapped, centre: Vec3): Buffer {
  const count = unwrapped.source.length;
  if (count > 65535) throw new Error(`too many vertices: ${count}`);
  const positions = Buffer.alloc(count * 12);
  const normals = Buffer.alloc(count * 4);
  const uvs = Buffer.alloc(count * 4);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  unwrapped.source.forEach((v, i) => {
    const p = sub(mesh.positions[v]!, centre);
    for (let axis = 0; axis < 3; axis++) {
      const value = Math.fround(p[axis]!);
      positions.writeFloatLE(value, i * 12 + axis * 4);
      min[axis] = Math.min(min[axis]!, value);
      max[axis] = Math.max(max[axis]!, value);
      normals.writeInt8(Math.round(mesh.normals[v]![axis]! * 127), i * 4 + axis);
    }
    for (let axis = 0; axis < 2; axis++)
      uvs.writeUInt16LE(Math.round((unwrapped.uv[i]![axis]! / TEXTURE) * 65535), i * 4 + axis * 2);
  });
  const indices = Buffer.alloc(Math.ceil((unwrapped.triangles.length * 6) / 4) * 4);
  unwrapped.triangles.flat().forEach((v, i) => indices.writeUInt16LE(v, i * 2));
  const buffers = [positions, normals, uvs, indices];
  let offset = 0;
  const bufferViews = buffers.map((data, i) => {
    const view = {
      buffer: 0,
      byteOffset: offset,
      byteLength: data.length,
      target: i === 3 ? 34963 : 34962,
      ...(i === 1 && { byteStride: 4 }),
    };
    offset += data.length;
    return view;
  });
  const json = {
    asset: { version: '2.0', generator: 'MISH scripts/seed/landing-femur.ts' },
    extensionsUsed: ['KHR_mesh_quantization'],
    extensionsRequired: ['KHR_mesh_quantization'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'femur' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5120, count, type: 'VEC3', normalized: true },
      { bufferView: 2, componentType: 5123, count, type: 'VEC2', normalized: true },
      { bufferView: 3, componentType: 5123, count: unwrapped.triangles.length * 3, type: 'SCALAR' },
    ],
    bufferViews,
    buffers: [{ byteLength: offset }],
  };
  const text = Buffer.from(JSON.stringify(json));
  const padded = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + padded.length + offset, 8);
  header.writeUInt32LE(padded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  const binary = Buffer.alloc(8);
  binary.writeUInt32LE(offset, 0);
  binary.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, padded, binary, ...buffers]);
}

export interface Femur {
  model: Buffer;
  texture: Buffer;
  areasTexture: Buffer;
  /** As the model file has it: centred on its box. */
  areas: { name: string; color: string; spots: Spot[] }[];
  /** For the checks: the mesh before it was cut into charts, in bone coordinates, with the area of each vertex. */
  mesh: Mesh;
  labels: number[];
  centre: Vec3;
}

export function buildFemur(step = 0.3): Femur {
  const mesh = surfaceNets(femurField, step);
  const neighbours = neighboursOf(mesh);
  const labels = labelVertices(mesh, neighbours);
  const centre = [0, 1, 2].map((axis) => {
    const values = mesh.positions.map((p) => p[axis]!);
    return (Math.min(...values) + Math.max(...values)) / 2;
  }) as Vec3;
  const unwrapped = unwrap(mesh);
  const textures = paint(mesh, neighbours, unwrapped, labels);
  const colours = AREAS.map(([, color]) => {
    const n = Number.parseInt(color.slice(1), 16);
    return [n >> 16, (n >> 8) & 255, n & 255] as const;
  });
  const spots = spotsOf(mesh, neighbours, labels);
  const shift = (p: Vec3) => sub(p, centre).map((c) => Math.round(c * 1000) / 1000) as Vec3;
  return {
    model: glb(mesh, unwrapped, centre),
    texture: palettePng(textures.surface, surfacePalette()),
    areasTexture: palettePng(textures.areas, colours),
    areas: AREAS.map(([name, color], i) => ({
      name,
      color,
      spots: spots[i]!.map(([point, normal]) => [shift(point), normal] as const),
    })),
    mesh,
    labels,
    centre,
  };
}
