/** How deep inside its area each triangle lies (#453), for the callout anchors. */

/** A min-heap of (distance, vertex) pairs for the interior distance (Dijkstra); stale entries are skipped by the caller. */
class DistanceHeap {
  private keys = new Float64Array(64);
  private values = new Int32Array(64);
  size = 0;
  push(key: number, value: number): void {
    if (this.size === this.keys.length) {
      const keys = new Float64Array(this.size * 2);
      keys.set(this.keys);
      this.keys = keys;
      const values = new Int32Array(this.size * 2);
      values.set(this.values);
      this.values = values;
    }
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent]! <= key) break;
      this.keys[i] = this.keys[parent]!;
      this.values[i] = this.values[parent]!;
      i = parent;
    }
    this.keys[i] = key;
    this.values[i] = value;
  }
  /** Removes the smallest entry; read it from {@link topKey} / {@link topValue} first. */
  pop(): void {
    const last = --this.size;
    const key = this.keys[last]!;
    const value = this.values[last]!;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= last) break;
      if (child + 1 < last && this.keys[child + 1]! < this.keys[child]!) child++;
      if (this.keys[child]! >= key) break;
      this.keys[i] = this.keys[child]!;
      this.values[i] = this.values[child]!;
      i = child;
    }
    this.keys[i] = key;
    this.values[i] = value;
  }
  topKey = () => this.keys[0]!;
  topValue = () => this.values[0]!;
}

/** Distance from p to the segment ab (all in one flat array: offsets of the three points). */
function segmentDistance(px: number, py: number, pz: number, c: Float32Array, a: number, b: number): number {
  const ax = c[a]!;
  const ay = c[a + 1]!;
  const az = c[a + 2]!;
  const abx = c[b]! - ax;
  const aby = c[b + 1]! - ay;
  const abz = c[b + 2]! - az;
  const ab2 = abx * abx + aby * aby + abz * abz;
  let t = ab2 > 0 ? ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / ab2 : 0;
  t = Math.min(1, Math.max(0, t));
  return Math.hypot(px - ax - t * abx, py - ay - t * aby, pz - az - t * abz);
}

/**
 * How deep inside its area each triangle of one part lies (#453): the distance from the triangle's centre to the edge of
 * the area, along the surface. The edge is every mesh edge that only one triangle of the part has (the border with
 * another colour, or a hole of the mesh); UV seams do not count (the corners are welded by position). The nearest
 * border edge is found by spreading from the border over the part's edges (Dijkstra), the distance to it is straight
 * (a chord on a curved surface). `null` for a closed part (no border: a whole sphere).
 */
export function interiorDepth(
  coords: Float32Array,
  members: Int32Array,
  weld: Int32Array,
  firstSlot: Int32Array,
  vertices: number,
): Float64Array | null {
  const edgeKey = (a: number, b: number) => (a < b ? a * vertices + b : b * vertices + a);
  const uses = new Map<number, number>();
  for (const t of members)
    for (let k = 0; k < 3; k++) {
      const a = weld[t * 3 + k]!;
      const b = weld[t * 3 + ((k + 1) % 3)]!;
      if (a === b) continue;
      const key = edgeKey(a, b);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  // Adjacency of the part's vertices (compressed rows) and the border's vertices.
  const degree = new Int32Array(vertices + 1);
  const border = new Uint8Array(vertices);
  let anyBorder = false;
  for (const [key, count] of uses) {
    const a = Math.floor(key / vertices);
    const b = key - a * vertices;
    degree[a]!++;
    degree[b]!++;
    if (count === 1) {
      border[a] = 1;
      border[b] = 1;
      anyBorder = true;
    }
  }
  if (!anyBorder) return null;
  const startOf = new Int32Array(vertices + 1);
  for (let v = 0; v < vertices; v++) startOf[v + 1] = startOf[v]! + degree[v]!;
  const fill = startOf.slice(0, vertices);
  const next = new Int32Array(startOf[vertices]!);
  for (const key of uses.keys()) {
    const a = Math.floor(key / vertices);
    const b = key - a * vertices;
    next[fill[a]!++] = b;
    next[fill[b]!++] = a;
  }
  // Each vertex carries the border edge nearest to it found so far and its straight distance to that edge, handed on
  // along the part's edges (the propagation of the nearest site): unlike summed edge lengths, a grid's staircase
  // does not make diagonal directions deeper than straight ones.
  const borderEdges: number[] = [];
  for (const [key, count] of uses) if (count === 1) borderEdges.push(Math.floor(key / vertices), key % vertices);
  const at = (v: number) => firstSlot[v]! * 3;
  const depth = new Float64Array(vertices).fill(Infinity);
  const site = new Int32Array(vertices).fill(-1);
  const heap = new DistanceHeap();
  for (let e = 0; e < borderEdges.length; e += 2)
    for (const v of [borderEdges[e]!, borderEdges[e + 1]!])
      if (depth[v] !== 0) {
        depth[v] = 0;
        site[v] = e;
        heap.push(0, v);
      }
  while (heap.size) {
    const d = heap.topKey();
    const v = heap.topValue();
    heap.pop();
    if (d > depth[v]!) continue;
    const e = site[v]!;
    const a = at(borderEdges[e]!);
    const b = at(borderEdges[e + 1]!);
    for (let k = startOf[v]!; k < startOf[v + 1]!; k++) {
      const w = next[k]!;
      const q = at(w);
      const nd = segmentDistance(coords[q]!, coords[q + 1]!, coords[q + 2]!, coords, a, b);
      if (nd < depth[w]!) {
        depth[w] = nd;
        site[w] = e;
        heap.push(nd, w);
      }
    }
  }
  const third = 1 / 3;
  const out = new Float64Array(members.length);
  members.forEach((t, m) => {
    const o = t * 9;
    const cx = (coords[o]! + coords[o + 3]! + coords[o + 6]!) * third;
    const cy = (coords[o + 1]! + coords[o + 4]! + coords[o + 7]!) * third;
    const cz = (coords[o + 2]! + coords[o + 5]! + coords[o + 8]!) * third;
    let best = Infinity;
    for (let k = 0; k < 3; k++) {
      const p = o + k * 3;
      const e = site[weld[t * 3 + k]!]!;
      if (e >= 0) {
        const viaCorner = segmentDistance(cx, cy, cz, coords, at(borderEdges[e]!), at(borderEdges[e + 1]!));
        if (viaCorner < best) best = viaCorner;
      }
      const a = weld[t * 3 + k]!;
      const b = weld[t * 3 + ((k + 1) % 3)]!;
      if (a !== b && uses.get(edgeKey(a, b)) === 1) {
        const straight = segmentDistance(cx, cy, cz, coords, p, o + ((k + 1) % 3) * 3);
        if (straight < best) best = straight;
      }
    }
    out[m] = best;
  });
  return out;
}
