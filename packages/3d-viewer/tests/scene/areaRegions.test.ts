import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AREA_ID_FIXTURE, fixtureId, fixtureRgba } from '../areaIdFixture';
import { covered, MAX_PASS_PIXELS, passSize, visibleAreas, type AreaIdResult } from '../../src/scene/AreaIdPass';
import {
  decodeAreaIdImage,
  distanceToEdge,
  encodeAreaIdPixel,
  MIN_REGION_RADIUS_PX,
  NO_AREA_ID,
  surfaceNormal,
  unproject,
  visibleRegions,
  type PassCamera,
} from '../../src/scene/areaRegions';

// #453 step 2: what the area-ID pass's image says – decoded, the distance of every pixel from its region's edge, and
// per area the pixel deepest inside its visible part (the dot), on a fixture image (tests/areaIdFixture.ts).

const ID = { A: 1, B: 2, C: 3, D: 4, E: 5 };
const fixture = () => {
  const { rgba, width, height } = fixtureRgba();
  return decodeAreaIdImage(rgba, width, height);
};
const idAt = (x: number, y: number) => fixtureId(AREA_ID_FIXTURE[y]![x]!);

/** The true distance from pixel (x, y)'s centre to its region's edge: the nearest pixel of another id or the border. */
function trueDepth(x: number, y: number) {
  const id = idAt(x, y);
  const height = AREA_ID_FIXTURE.length;
  const width = AREA_ID_FIXTURE[0]!.length;
  let best = Math.min(x + 0.5, y + 0.5, width - x - 0.5, height - y - 0.5);
  for (let v = 0; v < height; v++)
    for (let u = 0; u < width; u++) {
      if (idAt(u, v) === id) continue;
      // Distance to the nearest point of that pixel's square.
      const dx = Math.max(0, Math.abs(u - x) - 0.5);
      const dy = Math.max(0, Math.abs(v - y) - 0.5);
      best = Math.min(best, Math.hypot(dx, dy));
    }
  return best;
}

describe('#453 area-ID image', () => {
  it('decodes the read-back bytes (rows from the bottom) into ids and depths with rows from the top', () => {
    const { rgba, width, height } = fixtureRgba(AREA_ID_FIXTURE, (x) => x / 39);
    const image = decodeAreaIdImage(rgba, width, height);
    expect([image.width, image.height]).toEqual([40, 25]);
    expect(image.ids[1 * 40 + 1]).toBe(ID.A);
    expect(image.ids[16 * 40 + 1]).toBe(ID.C);
    expect(image.ids[1 * 40 + 35]).toBe(NO_AREA_ID);
    expect(image.ids[0]).toBe(0);
    expect(image.depth[16 * 40 + 39 - 39 + 10]! / 65535).toBeCloseTo(10 / 39, 4);
    // Every id round-trips, the two-byte ones too.
    expect(encodeAreaIdPixel(300, 1)).toEqual([44, 1, 255, 255]);
  });

  it('the distance from the edge is half a pixel at the edge, grows inwards and never leaks into a neighbour', () => {
    const image = fixture();
    const d = distanceToEdge(image.ids, image.width, image.height);
    const at = (x: number, y: number) => d[y * image.width + x]!;
    expect(at(1, 1)).toBe(0.5);
    // C is 5 high: its middle row is 2.5 from the edge.
    expect(at(14, 18)).toBeCloseTo(2.5, 5);
    // The image border is an edge too (E touches the right border).
    expect(at(39, 18)).toBe(0.5);
    // Never more than 8 % longer than the true distance, never shorter.
    for (let y = 0; y < image.height; y++)
      for (let x = 0; x < image.width; x++) {
        expect(at(x, y)).toBeGreaterThanOrEqual(trueDepth(x, y) - 1e-6);
        expect(at(x, y)).toBeLessThanOrEqual(trueDepth(x, y) * 1.09 + 0.5);
      }
  });

  it('a concave area: the dot is inside it, as deep as it gets – not at the centroid in its gap', () => {
    const regions = visibleRegions(fixture());
    const a = regions.get(ID.A)!;
    expect(idAt(a.x, a.y)).toBe(ID.A);
    // The centroid of the C lies in its gap (x ≈ 5.6, y ≈ 7) – outside the area.
    expect(idAt(6, 7)).toBe(0);
    let deepest = 0;
    for (let y = 0; y < 25; y++)
      for (let x = 0; x < 40; x++) if (idAt(x, y) === ID.A) deepest = Math.max(deepest, trueDepth(x, y));
    expect(trueDepth(a.x, a.y)).toBeGreaterThanOrEqual(deepest - 1);
    expect(a.radius).toBeGreaterThanOrEqual(1.5);
  });

  it('a split area: the dot is in its larger part', () => {
    const b = visibleRegions(fixture()).get(ID.B)!;
    expect(b.y).toBeLessThan(10);
    expect(b.x).toBeGreaterThanOrEqual(21);
    expect(b.x).toBeLessThanOrEqual(25);
    expect(b.pixels).toBe(9 * 9 + 4);
  });

  it('a long even strip: the dot is in the middle of its length, on its middle row', () => {
    const c = visibleRegions(fixture()).get(ID.C)!;
    expect(c.y).toBe(18);
    expect(Math.abs(c.x - 14.5)).toBeLessThanOrEqual(1);
    expect(c.radius).toBeCloseTo(2.5, 5);
  });

  it('an area cut by the image border: the border is its edge, the dot keeps away from it', () => {
    const e = visibleRegions(fixture()).get(ID.E)!;
    expect(e.x).toBeGreaterThanOrEqual(35);
    expect(e.x).toBeLessThanOrEqual(38);
    expect(e.radius).toBeLessThanOrEqual(3);
  });

  it('every side of the image is an edge: an area filling the whole image peaks in its middle', () => {
    const width = 9;
    const height = 7;
    const distance = distanceToEdge(new Uint16Array(width * height).fill(ID.A), width, height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        expect(distance[y * width + x]).toBeCloseTo(Math.min(x, y, width - 1 - x, height - 1 - y) + 0.5, 5);
  });

  it('regions come with their size and bounds; the bare surface is a region of its own, the background none', () => {
    const regions = visibleRegions(fixture());
    expect(regions.has(0)).toBe(false);
    expect(regions.get(NO_AREA_ID)).toMatchObject({ minX: 33, maxX: 39, minY: 1, maxY: 7, pixels: 7 * 7 });
    expect(regions.get(ID.D)).toMatchObject({ minX: 1, maxX: 20, minY: 22, maxY: 23, pixels: 40, radius: 0.5 });
  });
});

describe('#453 area-ID pass: visible areas', () => {
  const camera = new THREE.PerspectiveCamera(50, 40 / 25, 1, 11);
  camera.position.set(0, 0, 6);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const passCamera: PassCamera = {
    projectionInverse: camera.projectionMatrixInverse.elements,
    matrixWorld: camera.matrixWorld.elements,
    near: camera.near,
    far: camera.far,
  };
  /** The fixture as a pass result of a flat model at z = 0 (6 from the camera), for a canvas `scale` times larger. */
  function result(scale: number): AreaIdResult {
    const { rgba, width, height } = fixtureRgba(AREA_ID_FIXTURE, () => (6 - camera.near) / (camera.far - camera.near));
    const image = decodeAreaIdImage(rgba, width, height);
    return {
      width,
      height,
      cssWidth: width * scale,
      cssHeight: height * scale,
      camera: passCamera,
      layers: [{ keys: ['a', 'b', 'c', 'd', 'e'], image, regions: visibleRegions(image) }],
      timings: { draw: 0, read: 0, analyse: 0 },
    };
  }

  it('slivers are hidden: an area whose visible part is thinner than the dot needs has no label', () => {
    // A canvas three times the image: D is 2 image pixels high (half a pixel, 1.5 CSS pixels from its edge), below the
    // minimum of 4; the others are deeper than that.
    const seen = visibleAreas(result(3));
    expect(MIN_REGION_RADIUS_PX).toBe(4);
    expect([...seen.keys()].sort()).toEqual(['a', 'b', 'c', 'e']);
    expect(seen.get('c')!.radius).toBeCloseTo(7.5, 5);
    // A lower minimum lets D in.
    expect([...visibleAreas(result(3), 1).keys()].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('the minimum is in CSS pixels: the same image for a smaller canvas hides more', () => {
    expect([...visibleAreas(result(1)).keys()]).toEqual(['b']);
    const c = visibleAreas(result(3)).get('c')!;
    // CSS pixels: the image pixel's centre, scaled.
    expect(Math.abs(c.x - (14.5 + 0.5) * 3)).toBeLessThanOrEqual(3);
    expect(c.y).toBeCloseTo(18.5 * 3, 5);
  });

  it('the dot goes back onto the model: its point lies on the surface under the pixel, its normal faces the camera', () => {
    const c = visibleAreas(result(3)).get('c')!;
    // The model is the plane z = 0: the point is on it, where the pixel's ray meets it.
    expect(c.point[2]).toBeCloseTo(0, 3);
    const back = new THREE.Vector3(...c.point).project(camera);
    expect(((back.x + 1) / 2) * 40).toBeCloseTo(c.x / 3, 3);
    expect(((1 - back.y) / 2) * 25).toBeCloseTo(c.y / 3, 3);
    expect(c.normal![2]).toBeGreaterThan(0.999);
  });

  it('unproject: the background has no point; the normal comes from the depth around the pixel', () => {
    const image = result(1).layers[0]!.image;
    expect(unproject(image, passCamera, 0, 0)).toBeNull();
    expect(unproject(image, passCamera, 1, 1)).not.toBeNull();
    // A step that leaves the region on both sides cannot tell the normal (B's small part is 2 pixels wide).
    expect(surfaceNormal(image, passCamera, 30, 11, 1)).not.toBeNull();
    expect(surfaceNormal(image, passCamera, 30, 11, 5)).toBeNull();
  });

  it('coverage: where the model is (any id but the background)', () => {
    const r = result(1);
    expect(covered(r, 1, 1)).toBe(true);
    expect(covered(r, 35, 2)).toBe(true);
    expect(covered(r, 0, 0)).toBe(false);
    expect(covered(r, 99, 0)).toBe(false);
  });

  it('a large canvas is drawn scaled down to at most MAX_PASS_PIXELS, keeping its shape; a small one at its size', () => {
    expect(passSize(400, 300)).toEqual({ width: 400, height: 300 });
    for (const [w, h] of [
      [1280, 720],
      [1920, 1080],
      [3840, 2160],
    ] as const) {
      const size = passSize(w, h);
      expect(size.width * size.height).toBeLessThanOrEqual(MAX_PASS_PIXELS);
      expect(size.width / size.height).toBeCloseTo(w / h, 1);
    }
    expect(passSize(1920, 1080, Infinity)).toEqual({ width: 1920, height: 1080 });
  });
});
