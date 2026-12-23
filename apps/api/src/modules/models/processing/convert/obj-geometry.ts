// OBJ → indexed triangle geometry for the GLB conversion (ADR 0005 R28, M2-12). Runs inside the conversion worker
// (R29), so it must stay erasable TypeScript (no enums, no parameter properties): tests load the worker with Node's
// type stripping. It reads the text in chunks of any size (a 150 MB file is never one string) and keeps every number in
// typed arrays, whose bytes are counted against a budget: `resourceLimits` caps only the V8 heap, not ArrayBuffers.
//
// What it keeps is what the viewer's OBJLoader shows (three.js, M2-6): positions, texture coordinates EXACTLY as written
// (the area highlight samples the texture at them, so they are never quantised; glb.ts turns v to the rule of glTF), normals, and vertex colours
// (`v x y z r g b`, Agisoft Metashape writes them). Faces are fanned into triangles like OBJLoader does. Materials,
// groups, smoothing groups, lines and points are ignored: the viewer replaces materials with the model's textures and
// never resolves `mtllib` (#44).

/** The input cannot be converted (damaged OBJ, index out of range, absurd line). */
export class InvalidModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidModelError';
  }
}

/** The conversion needs more memory than its budget allows (MODEL_CONVERSION_MAX_MEMORY_MB). */
export class MemoryBudgetError extends Error {
  readonly requestedBytes: number;
  constructor(requestedBytes: number) {
    super(`conversion memory budget exceeded (${requestedBytes} bytes requested)`);
    this.requestedBytes = requestedBytes;
    this.name = 'MemoryBudgetError';
  }
}

/** Counts the bytes of the typed arrays the conversion holds. */
export class MemoryBudget {
  private used = 0;
  private readonly maxBytes: number;
  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }
  private peak = 0;
  get usedBytes(): number {
    return this.used;
  }
  /** The most ever held at once (the guard test compares it with the memory really used). */
  get peakBytes(): number {
    return this.peak;
  }
  take(bytes: number): void {
    if (this.used + bytes > this.maxBytes) throw new MemoryBudgetError(this.used + bytes);
    this.used += bytes;
    if (this.used > this.peak) this.peak = this.used;
  }
  give(bytes: number): void {
    this.used = Math.max(0, this.used - bytes);
  }
}

type TypedArrayCtor = Float32ArrayConstructor | Uint32ArrayConstructor | Int32ArrayConstructor;
type NumberArray = Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer> | Int32Array<ArrayBuffer>;

/** A typed array that doubles when full; its bytes are taken from the budget. */
class Growable<T extends NumberArray> {
  data: T;
  length = 0;
  private readonly ctor: TypedArrayCtor;
  private readonly budget: MemoryBudget;
  constructor(ctor: TypedArrayCtor, budget: MemoryBudget, initial = 1024) {
    this.ctor = ctor;
    this.budget = budget;
    budget.take(initial * ctor.BYTES_PER_ELEMENT);
    this.data = new ctor(initial) as T;
  }
  push(value: number): void {
    if (this.length === this.data.length) this.grow(this.length + 1);
    this.data[this.length++] = value;
  }
  grow(min: number): void {
    const size = Math.max(min, this.data.length * 2);
    this.budget.take(size * this.ctor.BYTES_PER_ELEMENT);
    const next = new this.ctor(size) as T;
    next.set(this.data);
    this.budget.give(this.data.byteLength);
    this.data = next;
  }
  /** The used part (a view, no copy). */
  view(): T {
    return this.data.subarray(0, this.length) as T;
  }
}

export interface ObjGeometry {
  /** xyz per vertex. */
  readonly positions: Float32Array<ArrayBuffer>;
  /** uv per vertex, as written in the OBJ; null when no face names a `vt`. */
  readonly uvs: Float32Array<ArrayBuffer> | null;
  /** xyz per vertex; null unless every face corner names a `vn`. */
  readonly normals: Float32Array<ArrayBuffer> | null;
  /** rgb per vertex (0–1); null unless every `v` carries a colour. */
  readonly colors: Float32Array<ArrayBuffer> | null;
  /** Three indices per triangle. */
  readonly indices: Uint32Array<ArrayBuffer>;
  readonly vertexCount: number;
  readonly triangleCount: number;
}

/** A line longer than this is not an OBJ statement (a binary file or an attack on the carry buffer). */
export const MAX_LINE_CHARS = 64 * 1024;
const MAX_FACE_CORNERS = 256;
/**
 * Corners of one position looked up by walking its chain; beyond this many distinct corners (a position with thousands
 * of texture coordinates, DEVCR-M2-12 MINOR-3 `uv-chain`) the rest go to a hash map, so a lookup never walks further.
 */
const CHAIN_CAP = 32;

/**
 * Incremental OBJ reader. Each face corner `v/vt/vn` becomes one output vertex; identical corners are shared (a
 * per-position chain of the corners seen so far), so the result is an indexed mesh with as many vertices as there are
 * distinct corners — what OBJLoader draws, without its per-triangle duplication.
 */
export class ObjGeometryBuilder {
  private readonly budget: MemoryBudget;
  private carry = '';
  private lineNo = 0;
  private readonly v: Growable<Float32Array<ArrayBuffer>>;
  private readonly vc: Growable<Float32Array<ArrayBuffer>>;
  private readonly vt: Growable<Float32Array<ArrayBuffer>>;
  private readonly vn: Growable<Float32Array<ArrayBuffer>>;
  private vertexCount = 0;
  private coloredVertices = 0;
  private texCount = 0;
  private normalCount = 0;
  // Output vertices: the source triple and the chain of corners with the same position.
  private readonly outPos: Growable<Int32Array<ArrayBuffer>>;
  private readonly outTex: Growable<Int32Array<ArrayBuffer>>;
  private readonly outNor: Growable<Int32Array<ArrayBuffer>>;
  private readonly next: Growable<Int32Array<ArrayBuffer>>;
  private readonly head: Growable<Int32Array<ArrayBuffer>>;
  private readonly chainLength: Growable<Int32Array<ArrayBuffer>>;
  private readonly overflow = new Map<string, number>();
  private readonly indices: Growable<Uint32Array<ArrayBuffer>>;
  private anyTex = false;
  private allNormals = true;
  private readonly corners: number[] = [];

  constructor(budget: MemoryBudget) {
    this.budget = budget;
    this.v = new Growable(Float32Array, budget);
    this.vc = new Growable(Float32Array, budget);
    this.vt = new Growable(Float32Array, budget);
    this.vn = new Growable(Float32Array, budget);
    this.outPos = new Growable(Int32Array, budget);
    this.outTex = new Growable(Int32Array, budget);
    this.outNor = new Growable(Int32Array, budget);
    this.next = new Growable(Int32Array, budget);
    this.head = new Growable(Int32Array, budget);
    this.chainLength = new Growable(Int32Array, budget);
    this.indices = new Growable(Uint32Array, budget);
  }

  feed(chunk: string): void {
    let text = this.carry + chunk;
    // A "\r" at the end may be the first half of "\r\n".
    const heldCr = text.endsWith('\r');
    if (heldCr) text = text.slice(0, -1);
    let start = 0;
    // Next "\n" and "\r" at or after `start`, each searched again only once passed (no rescans: O(length)).
    let n = text.indexOf('\n');
    let r = text.indexOf('\r');
    for (;;) {
      if (n !== -1 && n < start) n = text.indexOf('\n', start);
      if (r !== -1 && r < start) r = text.indexOf('\r', start);
      const nl = n === -1 ? r : r === -1 ? n : Math.min(n, r);
      if (nl === -1) break;
      this.line(text.slice(start, nl));
      start = text[nl] === '\r' && text[nl + 1] === '\n' ? nl + 2 : nl + 1;
    }
    this.carry = text.slice(start) + (heldCr ? '\r' : '');
    if (this.carry.length > MAX_LINE_CHARS) throw new InvalidModelError(`line ${this.lineNo + 1} is too long`);
  }

  finish(): ObjGeometry {
    if (this.carry !== '') for (const l of this.carry.split('\r')) if (l !== '') this.line(l);
    this.carry = '';
    const triangles = this.dropDuplicateTriangles();
    if (this.vertexCount === 0 || triangles === 0) throw new InvalidModelError('no vertices or no faces');
    const n = this.outPos.length;
    const positions = this.alloc(Float32Array, n * 3);
    const uvs = this.anyTex ? this.alloc(Float32Array, n * 2) : null;
    const withNormals = this.allNormals && this.normalCount > 0;
    const normals = withNormals ? this.alloc(Float32Array, n * 3) : null;
    const withColors = this.coloredVertices === this.vertexCount;
    const colors = withColors ? this.alloc(Float32Array, n * 3) : null;
    const v = this.v.data;
    const vt = this.vt.data;
    const vn = this.vn.data;
    const vc = this.vc.data;
    for (let i = 0; i < n; i++) {
      const p = this.outPos.data[i]!;
      positions[i * 3] = v[p * 3]!;
      positions[i * 3 + 1] = v[p * 3 + 1]!;
      positions[i * 3 + 2] = v[p * 3 + 2]!;
      if (colors) {
        colors[i * 3] = vc[p * 3]!;
        colors[i * 3 + 1] = vc[p * 3 + 1]!;
        colors[i * 3 + 2] = vc[p * 3 + 2]!;
      }
      const t = this.outTex.data[i]!;
      if (uvs && t >= 0) {
        uvs[i * 2] = vt[t * 2]!;
        uvs[i * 2 + 1] = vt[t * 2 + 1]!;
      }
      const m = this.outNor.data[i]!;
      if (normals && m >= 0) {
        normals[i * 3] = vn[m * 3]!;
        normals[i * 3 + 1] = vn[m * 3 + 1]!;
        normals[i * 3 + 2] = vn[m * 3 + 2]!;
      }
    }
    return {
      positions,
      uvs,
      normals,
      colors,
      indices: this.indices.view(),
      vertexCount: n,
      triangleCount: triangles,
    };
  }

  /**
   * Drops repeated triangles (the same corners in the same winding, from any starting corner): they draw nothing more,
   * and many copies sharing a vertex make the vertex cache optimisation quadratic (DEVCR-M2-12 MINOR-3). The opposite
   * winding is another face (its back side) and stays. Linear: an open-addressing table of triangle numbers, 4 bytes
   * per slot at most 50 % full, taken from the budget. Returns the number of triangles kept.
   */
  private dropDuplicateTriangles(): number {
    const idx = this.indices.data;
    const count = this.indices.length / 3;
    let size = 1;
    while (size < count * 2) size *= 2;
    this.budget.take(size * 4);
    const table = new Int32Array(size).fill(-1);
    const mask = size - 1;
    let kept = 0;
    for (let t = 0; t < count; t++) {
      let a = idx[t * 3]!;
      let b = idx[t * 3 + 1]!;
      let c = idx[t * 3 + 2]!;
      // Rotate so the smallest corner comes first (keeps the winding).
      if (b < a && b < c) [a, b, c] = [b, c, a];
      else if (c < a && c < b) [a, b, c] = [c, a, b];
      let slot = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) & mask;
      let duplicate = false;
      for (;;) {
        const other = table[slot]!;
        if (other === -1) break;
        if (idx[other * 3] === a && idx[other * 3 + 1] === b && idx[other * 3 + 2] === c) {
          duplicate = true;
          break;
        }
        slot = (slot + 1) & mask;
      }
      if (duplicate) continue;
      idx[kept * 3] = a;
      idx[kept * 3 + 1] = b;
      idx[kept * 3 + 2] = c;
      table[slot] = kept;
      kept++;
    }
    this.budget.give(size * 4);
    this.indices.length = kept * 3;
    return kept;
  }

  private alloc<C extends Float32ArrayConstructor>(ctor: C, length: number): Float32Array<ArrayBuffer> {
    this.budget.take(length * ctor.BYTES_PER_ELEMENT);
    return new ctor(length);
  }

  private line(raw: string): void {
    this.lineNo++;
    const line = raw.trim();
    if (line === '' || line.charCodeAt(0) === 35 /* # */) return;
    const parts = line.split(/\s+/);
    switch (parts[0]) {
      case 'v': {
        if (parts.length < 4) throw this.invalid('vertex needs x y z');
        for (let i = 1; i <= 3; i++) this.v.push(this.num(parts[i]));
        if (parts.length >= 7) {
          for (let i = 4; i <= 6; i++) this.vc.push(this.num(parts[i]));
          this.coloredVertices++;
        } else for (let i = 0; i < 3; i++) this.vc.push(1);
        this.head.push(-1);
        this.chainLength.push(0);
        this.vertexCount++;
        return;
      }
      case 'vt':
        if (parts.length < 2) throw this.invalid('texture coordinate needs u');
        this.vt.push(this.num(parts[1]));
        this.vt.push(parts.length > 2 ? this.num(parts[2]) : 0);
        this.texCount++;
        return;
      case 'vn':
        if (parts.length < 4) throw this.invalid('normal needs x y z');
        for (let i = 1; i <= 3; i++) this.vn.push(this.num(parts[i]));
        this.normalCount++;
        return;
      case 'f':
        this.face(parts);
        return;
      default:
        // o, g, s, usemtl, mtllib, l, p, curves …: nothing the viewer shows (see the file comment).
        return;
    }
  }

  private face(parts: string[]): void {
    const count = parts.length - 1;
    if (count < 3) throw this.invalid('face needs at least 3 corners');
    if (count > MAX_FACE_CORNERS) throw this.invalid('face has too many corners');
    const corners = this.corners;
    corners.length = 0;
    for (let i = 1; i <= count; i++) corners.push(this.corner(parts[i]!));
    // Fan triangulation (OBJLoader: a, b, c, then a, c, d, …). A triangle with two corners on the same position has no
    // area and draws nothing; it is dropped here, because thousands of them around one vertex make the vertex cache
    // optimisation quadratic (DEVCR-M2-12 MINOR-3: 40 000 of them, 320 KB, took 46 s).
    const pos = this.outPos.data;
    for (let i = 1; i + 1 < count; i++) {
      const a = corners[0]!;
      const b = corners[i]!;
      const c = corners[i + 1]!;
      if (pos[a] === pos[b] || pos[b] === pos[c] || pos[a] === pos[c]) continue;
      this.indices.push(a);
      this.indices.push(b);
      this.indices.push(c);
    }
  }

  /** `v`, `v/vt`, `v//vn` or `v/vt/vn` (1-based, negative = relative) → output vertex index. */
  private corner(token: string): number {
    const [ps, ts, ns] = token.split('/');
    const p = this.resolve(ps, this.vertexCount, 'vertex');
    const t = ts === undefined || ts === '' ? -1 : this.resolve(ts, this.texCount, 'texture coordinate');
    const m = ns === undefined || ns === '' ? -1 : this.resolve(ns, this.normalCount, 'normal');
    if (t >= 0) this.anyTex = true;
    if (m < 0) this.allNormals = false;
    for (let c = this.head.data[p]!; c !== -1; c = this.next.data[c]!)
      if (this.outTex.data[c] === t && this.outNor.data[c] === m) return c;
    const full = this.chainLength.data[p]! >= CHAIN_CAP;
    const key = full ? `${p}/${t}/${m}` : '';
    if (full) {
      const known = this.overflow.get(key);
      if (known !== undefined) return known;
    }
    const index = this.outPos.length;
    this.outPos.push(p);
    this.outTex.push(t);
    this.outNor.push(m);
    if (full) {
      this.next.push(-1);
      this.overflow.set(key, index);
    } else {
      this.next.push(this.head.data[p]!);
      this.head.data[p] = index;
      this.chainLength.data[p]!++;
    }
    return index;
  }

  private resolve(token: string | undefined, count: number, what: string): number {
    const n = Number(token);
    if (!Number.isInteger(n) || n === 0) throw this.invalid(`bad ${what} index`);
    const index = n > 0 ? n - 1 : count + n;
    if (index < 0 || index >= count) throw this.invalid(`${what} index out of range`);
    return index;
  }

  private num(token: string | undefined): number {
    const n = Number(token);
    // Stored as float32: 1e39 would become Infinity and the GLB's bounds null (DEVCR-M2-12 NIT-2).
    if (!Number.isFinite(n) || !Number.isFinite(Math.fround(n))) throw this.invalid('not a float32 number');
    return n;
  }

  private invalid(message: string): InvalidModelError {
    return new InvalidModelError(`line ${this.lineNo}: ${message}`);
  }
}
