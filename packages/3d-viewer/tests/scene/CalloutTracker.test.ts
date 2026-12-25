import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  CalloutTracker,
  GOOD_FACING,
  PASS_INTERVAL_MS,
  PENDING_MS,
  REST_MS,
  REST_PX,
  type CalloutFrame,
  type SeenArea,
} from '../../src/scene/CalloutTracker';
import { CALLOUT_LIMIT, layoutCallouts } from '../../src/scene/calloutLayout';
import type { AreaAnchor } from '../../src/scene/areaAnchors';
import type { Vec3 } from '../../src/scene/vec3';

// #286, #453: the camera-dependent part of the callouts – projection onto the canvas, turned-away / off-canvas /
// not-visible areas, the limit of 12, and doing the work only when something changed. The area-ID pass (AreaIdPass in
// the scene, a stand-in here) runs only when the camera is at rest and gives each visible area the place of its dot.

const SIZE = { width: 400, height: 300 };

type Seen = ReadonlyMap<string, SeenArea>;

function setup(
  anchors: AreaAnchor[],
  options: { hiddenKeys?: string[]; seen?: Record<string, SeenArea>; pass?: boolean } = {},
) {
  const camera = new THREE.PerspectiveCamera(45, SIZE.width / SIZE.height, 0.1, 100);
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  let clock = 0;
  const frames: CalloutFrame[] = [];
  // The stand-in pass sees every anchor's main place except `hiddenKeys`, or the place `seen` gives.
  const visible = vi.fn((): Seen => {
    const map = new Map<string, SeenArea>();
    for (const a of anchors)
      if (!options.hiddenKeys?.includes(a.key))
        map.set(a.key, options.seen?.[a.key] ?? { point: a.point, normal: a.surfaceNormal });
    return map;
  });
  const tracker = new CalloutTracker(
    { camera, size: () => SIZE, ...(options.pass === false ? {} : { visible }) },
    (frame) => frames.push(frame),
    () => clock,
  );
  tracker.setAnchors(anchors);
  return {
    camera,
    tracker,
    frames,
    visible,
    advance: (ms: number) => void (clock += ms),
    move(x: number, y: number, z: number) {
      camera.position.set(x, y, z);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
    },
    keys: () => frames.at(-1)!.items.map((i) => i.key),
  };
}

const anchor = (key: string, point: Vec3, normal: Vec3 = [0, 0, 1], surface = 1) =>
  ({ key, point, normal, surfaceNormal: normal, surface, triangles: 1 }) satisfies AreaAnchor;

/** Where `point` lands on the canvas with `camera` (as the tracker rounds it). */
function projected(camera: THREE.PerspectiveCamera, point: Vec3) {
  const ndc = new THREE.Vector3(...point).project(camera);
  return {
    x: Math.round(((ndc.x + 1) / 2) * SIZE.width * 10) / 10,
    y: Math.round(((1 - ndc.y) / 2) * SIZE.height * 10) / 10,
  };
}

describe('#286 CalloutTracker', () => {
  it('projects an anchor to canvas pixels: the centre of the view is the centre of the canvas', () => {
    const { tracker, frames } = setup([anchor('a', [0, 0, 0])]);
    tracker.update();
    expect(frames).toHaveLength(1);
    expect(frames[0]!.width).toBe(400);
    expect(frames[0]!.items).toHaveLength(1);
    expect(frames[0]!.items[0]!.x).toBeCloseTo(200, 0);
    expect(frames[0]!.items[0]!.y).toBeCloseTo(150, 0);
    // A point to the right and up lands right of and above the centre.
    const second = setup([anchor('b', [1, 1, 0])]);
    second.tracker.update();
    const point = second.frames[0]!.items[0]!;
    expect(point.x).toBeGreaterThan(200);
    expect(point.y).toBeLessThan(150);
  });

  it('an anchor turned away from the camera (normal · direction < 0.1) is hidden, one at an angle is shown', () => {
    const { tracker, frames } = setup([
      anchor('front', [0, 0, 0], [0, 0, 1]),
      anchor('back', [0.5, 0, 0], [0, 0, -1]),
      anchor('edge', [-0.5, 0, 0], [1, 0, 0]),
      anchor('angled', [0, 0.5, 0], [0, 0.5, 1]),
    ]);
    tracker.update();
    expect(frames[0]!.items.map((i) => i.key).sort()).toEqual(['angled', 'front']);
  });

  it('rotating the camera around the model hides what turns away and keeps the rest', () => {
    const { tracker, frames, move, advance } = setup([anchor('front', [0, 0, 0], [0, 0, 1])]);
    tracker.update();
    advance(REST_MS);
    tracker.update();
    expect(frames.at(-1)!.items).toHaveLength(1);
    // The place the pass gave turns away with the model too (its normal is known).
    move(5, 0, 0.2);
    advance(1000);
    tracker.update();
    expect(frames.at(-1)!.items).toHaveLength(0);
  });

  it('an anchor outside the canvas or behind the camera is hidden', () => {
    const { tracker, frames } = setup([
      anchor('in', [0, 0, 0]),
      anchor('right', [50, 0, 0]),
      anchor('behind', [0, 0, 10]),
    ]);
    tracker.update();
    expect(frames[0]!.items.map((i) => i.key)).toEqual(['in']);
  });

  it('an area the pass does not see (behind the model, a sliver) gets no callout once the camera rests', () => {
    const { tracker, frames, advance } = setup([anchor('a', [0, 0, 0]), anchor('b', [0.5, 0, 0])], {
      hiddenKeys: ['a'],
    });
    tracker.update();
    // The first frame is shown at once from the anchors (nothing is drawn while the view is new); the pass follows at rest.
    expect(
      frames
        .at(-1)!
        .items.map((i) => i.key)
        .sort(),
    ).toEqual(['a', 'b']);
    advance(REST_MS);
    tracker.update();
    expect(frames.at(-1)!.items.map((i) => i.key)).toEqual(['b']);
  });

  it('what the pass does not see makes room for the next area: 12 visible ones are shown while 16 face the camera', () => {
    const many = Array.from({ length: 16 }, (_v, i) =>
      anchor(`a${i}`, [-1.75 + (i % 8) * 0.5, -0.5 + Math.floor(i / 8) * 0.5, 0], [0, 0, 1], 100 - i),
    );
    const { tracker, frames, advance } = setup(many, { hiddenKeys: ['a0', 'a1', 'a2'] });
    tracker.update();
    advance(REST_MS);
    tracker.update();
    const keys = frames.at(-1)!.items.map((i) => i.key);
    expect(keys).toHaveLength(CALLOUT_LIMIT);
    expect(keys).not.toContain('a0');
    expect(keys).toContain('a14');
    expect(keys).not.toContain('a15');
  });

  it('no pass runs while the camera keeps moving; it runs once, after the camera rested', () => {
    const { tracker, advance, camera, visible } = setup([anchor('a', [0, 0, 0])]);
    tracker.update();
    // 16 ms frames for two seconds with the camera turning every frame: the pass never runs.
    for (let i = 0; i < 125; i++) {
      camera.position.x += 0.01;
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      advance(16);
      tracker.update();
    }
    expect(visible).not.toHaveBeenCalled();
    // Stopped: not at once, but after the camera has rested.
    advance(REST_MS - 1);
    tracker.update();
    expect(visible).not.toHaveBeenCalled();
    advance(1);
    tracker.update();
    expect(visible).toHaveBeenCalledTimes(1);
    // And no more while nothing changes.
    advance(5000);
    tracker.update();
    expect(visible).toHaveBeenCalledTimes(1);
  });

  it('a camera that moves, stops and moves again gets a pass at most every 250 ms (about 4 a second)', () => {
    const { tracker, advance, camera, visible } = setup([anchor('a', [0, 0, 0])]);
    const nudge = () => {
      camera.position.x += 0.01;
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
    };
    tracker.update();
    // Short moves with a rest of 130 ms between: the interval, not the rest, limits the passes.
    let elapsed = 0;
    while (elapsed < 2000) {
      nudge();
      advance(16);
      tracker.update();
      advance(130);
      tracker.update();
      elapsed += 146;
    }
    expect(PASS_INTERVAL_MS).toBe(250);
    expect(visible.mock.calls.length).toBeGreaterThan(0);
    expect(visible.mock.calls.length).toBeLessThanOrEqual(Math.ceil(elapsed / PASS_INTERVAL_MS) + 1);
  });

  it('while the camera moves an area the pass did not see stays hidden (no flicker), and no pass runs', () => {
    const { tracker, frames, advance, move, visible } = setup([anchor('a', [0, 0, 0]), anchor('b', [0.5, 0, 0])], {
      hiddenKeys: ['a'],
    });
    tracker.update();
    advance(REST_MS);
    tracker.update();
    expect(frames.at(-1)!.items.map((i) => i.key)).toEqual(['b']);
    move(0.3, 0, 5);
    advance(16);
    tracker.update();
    expect(frames.at(-1)!.items.map((i) => i.key)).toEqual(['b']);
    expect(visible).toHaveBeenCalledTimes(1);
  });

  describe('a pass that answers later (the asynchronous GPU read)', () => {
    /** A tracker whose pass is a promise the test settles by hand. */
    function lateSetup() {
      const anchors = [anchor('a', [0, 0, 0]), anchor('b', [0.5, 0, 0])];
      const base = setup(anchors);
      const answers: ((seen: Seen | null) => void)[] = [];
      const camera = base.camera;
      let clock = 0;
      const frames: CalloutFrame[] = [];
      const visible = vi.fn(
        () =>
          new Promise<Seen | null>((resolve) => {
            answers.push(resolve);
          }),
      );
      const tracker = new CalloutTracker(
        { camera, size: () => SIZE, visible },
        (frame) => frames.push(frame),
        () => clock,
      );
      tracker.setAnchors(anchors);
      const only = (...keys: string[]): Seen =>
        new Map(anchors.filter((a) => keys.includes(a.key)).map((a) => [a.key, { point: a.point, normal: null }]));
      return {
        tracker,
        frames,
        visible,
        answers,
        camera,
        only,
        advance: (ms: number) => void (clock += ms),
        keys: () => frames.at(-1)!.items.map((i) => i.key),
        flush: () => new Promise((resolve) => setTimeout(resolve, 0)),
      };
    }

    it('the frame is shown at once, the answer takes the hidden area out when it arrives, and no second pass starts meanwhile', async () => {
      const { tracker, visible, answers, advance, keys, flush, only, frames } = lateSetup();
      tracker.update();
      advance(REST_MS);
      tracker.update();
      expect(visible).toHaveBeenCalledTimes(1);
      expect(keys().sort()).toEqual(['a', 'b']);
      advance(PENDING_MS - REST_MS - 1);
      tracker.update();
      expect(visible).toHaveBeenCalledTimes(1);
      answers[0]!(only('b'));
      await flush();
      expect(keys()).toEqual(['b']);
      expect(frames.at(-1)!.settled).toBe(true);
    });

    it('an answer for a camera that has moved since is dropped, the view at rest gets a pass again', async () => {
      const { tracker, visible, answers, advance, keys, flush, camera, only } = lateSetup();
      tracker.update();
      advance(REST_MS);
      tracker.update();
      camera.position.x += 0.3;
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      advance(16);
      tracker.update();
      answers[0]!(only());
      await flush();
      expect(keys().sort()).toEqual(['a', 'b']);
      // The stale answer must not have been kept either: a further small move shows both areas again.
      camera.position.x += 0.01;
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      advance(16);
      tracker.update();
      expect(keys().sort()).toEqual(['a', 'b']);
      advance(REST_MS + PASS_INTERVAL_MS);
      tracker.update();
      expect(visible).toHaveBeenCalledTimes(2);
    });

    it('a pass that never answers does not hold the labels back: they show at their anchors, and it is tried again', () => {
      const { tracker, visible, advance, keys } = lateSetup();
      tracker.update();
      expect(keys().sort()).toEqual(['a', 'b']);
      advance(REST_MS);
      tracker.update();
      expect(visible).toHaveBeenCalledTimes(1);
      advance(PENDING_MS - REST_MS);
      tracker.update();
      expect(visible).toHaveBeenCalledTimes(1);
      advance(REST_MS);
      tracker.update();
      expect(keys().sort()).toEqual(['a', 'b']);
      advance(PASS_INTERVAL_MS);
      tracker.update();
      expect(visible).toHaveBeenCalledTimes(2);
    });

    it('cancelling (leaving, the callouts off) drops the answer', async () => {
      const { tracker, answers, advance, keys, flush, only } = lateSetup();
      tracker.update();
      advance(REST_MS);
      tracker.update();
      tracker.cancel();
      answers[0]!(only());
      await flush();
      expect(keys().sort()).toEqual(['a', 'b']);
    });

    it('a pass that cannot tell (null: no area-index image, no WebGL read) leaves the anchors in charge', async () => {
      const { tracker, answers, advance, keys, flush, frames } = lateSetup();
      tracker.update();
      advance(REST_MS);
      tracker.update();
      answers[0]!(null);
      await flush();
      expect(keys().sort()).toEqual(['a', 'b']);
      expect(frames.at(-1)!.settled ?? false).toBe(false);
    });
  });

  it('a ring area whose main anchor is on the far side is labelled at the alternative that faces the camera', () => {
    const ring = {
      ...anchor('ring', [0.8, 0, -1], [0, 0, -1]),
      alternatives: [
        { point: [-0.8, 0, 1] as Vec3, surfaceNormal: [0, 0, 1] as Vec3 },
        { point: [0.5, 0, 1] as Vec3, surfaceNormal: [0.2, 0, 1] as Vec3 },
      ],
    };
    const { tracker, frames, visible } = setup([ring]);
    tracker.update();
    // The most facing place is chosen: the alternative on the near side (x < 0 on the screen), not the far one.
    expect(frames[0]!.items).toHaveLength(1);
    expect(frames[0]!.items[0]!.x).toBeLessThan(200);
    expect(visible).not.toHaveBeenCalled();
  });

  it('the main anchor is kept while it faces the camera, whatever the alternatives', () => {
    const area = {
      ...anchor('a', [0.5, 0, 0], [0, 0, 1]),
      alternatives: [{ point: [-0.5, 0, 0] as Vec3, surfaceNormal: [0, 0, 1] as Vec3 }],
    };
    const { tracker, frames } = setup([area]);
    tracker.update();
    expect(frames[0]!.items[0]!.x).toBeGreaterThan(200);
  });

  it('the main place is taken while it faces the camera well enough, even when another one faces more', () => {
    const half = Math.SQRT1_2;
    const area = {
      ...anchor('a', [0.5, 0, 0], [half, 0, half]),
      alternatives: [{ point: [-0.5, 0, 0] as Vec3, surfaceNormal: [0, 0, 1] as Vec3 }],
    };
    const { tracker, frames } = setup([area]);
    tracker.update();
    expect(frames[0]!.items[0]!.x).toBeGreaterThan(200);
  });

  it("the anchor's own surface normal decides facing, not the mean normal of the area", () => {
    const { tracker, frames } = setup([
      { ...anchor('ring', [0, 0, 0], [0, -1, 0]), surfaceNormal: [0, 0, 1] },
      { ...anchor('tilted', [0.5, 0, 0], [0, 0, 1]), surfaceNormal: [0, 0, -1] },
    ]);
    tracker.update();
    expect(frames[0]!.items.map((i) => i.key)).toEqual(['ring']);
  });

  it('at most 12 callouts, the selected area (even a small one) first, then the largest', () => {
    const many = Array.from({ length: 30 }, (_v, i) =>
      anchor(`a${i}`, [-1.5 + (i % 10) * 0.3, -0.5 + Math.floor(i / 10) * 0.4, 0], [0, 0, 1], i + 1),
    );
    const { tracker, frames } = setup(many);
    tracker.update();
    expect(CALLOUT_LIMIT).toBe(12);
    const keys = frames.at(-1)!.items.map((i) => i.key);
    expect(keys).toHaveLength(12);
    expect(keys[0]).toBe('a29');
    expect(keys).not.toContain('a0');

    tracker.setSelected('a0');
    tracker.update();
    const selected = frames.at(-1)!.items.map((i) => i.key);
    expect(selected).toHaveLength(12);
    expect(selected[0]).toBe('a0');
  });

  it('works only when something changed: an idle camera costs no frame', () => {
    const { tracker, frames, advance, camera } = setup([anchor('a', [0.3, 0, 0])]);
    const project = vi.spyOn(THREE.Vector3.prototype, 'project');
    tracker.update();
    expect(frames).toHaveLength(1);
    // The one pass after the view has rested is part of getting started (the frame is then settled).
    advance(REST_MS);
    tracker.update();
    expect(frames).toHaveLength(2);
    expect(frames[1]!.settled).toBe(true);
    const projected = project.mock.calls.length;
    for (let i = 0; i < 20; i++) {
      advance(1000);
      tracker.update();
    }
    expect(frames).toHaveLength(2);
    expect(project.mock.calls.length).toBe(projected);

    camera.position.x += 0.5;
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    tracker.update();
    expect(frames).toHaveLength(3);
    expect(frames[2]!.items[0]!.x).not.toBe(frames[0]!.items[0]!.x);
    expect(frames[2]!.settled).toBe(false);
  });

  it('no anchors (callouts off, areas not known yet) emits one empty frame and nothing after', () => {
    const { tracker, frames } = setup([]);
    tracker.update();
    tracker.update();
    expect(frames).toHaveLength(1);
    expect(frames[0]!.items).toEqual([]);
  });

  it('new anchors replace the old ones, clearing them empties the frame', () => {
    const { tracker, frames } = setup([anchor('old', [0, 0, 0])]);
    tracker.update();
    tracker.setAnchors([anchor('new', [0.5, 0, 0])]);
    tracker.update();
    expect(frames.at(-1)!.items.map((i) => i.key)).toEqual(['new']);
    tracker.setAnchors(null);
    tracker.update();
    expect(frames.at(-1)!.items).toEqual([]);
  });
});

describe('#453 CalloutTracker: the dot in the middle of the visible part', () => {
  it('no stickiness: once the main anchor faces the camera well again, the label is back on it', () => {
    // A ring: the main place looks along +x, an alternative along +z. Turning the camera from +x towards +z moves the
    // label to the alternative; turning back (the alternative still faces the camera well) brings it back to the main.
    const ring = {
      ...anchor('ring', [1, 0, 0], [1, 0, 0]),
      alternatives: [{ point: [0, 0, 1] as Vec3, surfaceNormal: [0, 0, 1] as Vec3 }],
    };
    const { tracker, frames, move, camera } = setup([ring], { pass: false });
    const at = (degrees: number) => {
      const theta = (degrees * Math.PI) / 180;
      move(6 * Math.cos(theta), 0, 6 * Math.sin(theta));
      tracker.update();
      return frames.at(-1)!.items[0]!;
    };
    expect(at(0)).toMatchObject(projected(camera, [1, 0, 0]));
    expect(at(80)).toMatchObject(projected(camera, [0, 0, 1]));
    // 30°: the main place faces the camera with cos ≈ 0.8 (≥ GOOD_FACING), the alternative with 0.5 (it used to stay).
    const back = at(30);
    expect(GOOD_FACING).toBe(0.35);
    expect(back).toMatchObject(projected(camera, [1, 0, 0]));
  });

  it('at rest the dot goes where the pass puts it (the middle of the visible part), not to the anchor', () => {
    const area = anchor('a', [0, 0, 0]);
    const seen: SeenArea = { point: [0.6, -0.3, 0], normal: [0, 0, 1] };
    const { tracker, frames, advance, camera } = setup([area], { seen: { a: seen } });
    tracker.update();
    expect(frames.at(-1)!.items[0]).toMatchObject(projected(camera, area.point));
    expect(frames.at(-1)!.settled).toBe(false);
    advance(REST_MS);
    tracker.update();
    expect(frames.at(-1)!.items[0]).toMatchObject(projected(camera, seen.point));
    expect(frames.at(-1)!.settled).toBe(true);
  });

  it('while the camera moves the dot stays on its spot of the surface (projected), and is placed anew only at rest', () => {
    const area = anchor('a', [0, 0, 0]);
    const seen: SeenArea = { point: [0.6, -0.3, 0], normal: [0, 0, 1] };
    const { tracker, frames, advance, camera, visible } = setup([area], { seen: { a: seen } });
    tracker.update();
    advance(REST_MS);
    tracker.update();
    for (let i = 1; i <= 10; i++) {
      camera.position.x = 0.1 * i;
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      advance(16);
      tracker.update();
      // Exactly where the spot is seen from the moving camera: no jump to the anchor, no slide.
      expect(frames.at(-1)!.items[0]).toMatchObject(projected(camera, seen.point));
      expect(frames.at(-1)!.settled).toBe(false);
    }
    expect(visible).toHaveBeenCalledTimes(1);
    advance(REST_MS);
    tracker.update();
    expect(visible).toHaveBeenCalledTimes(2);
    expect(frames.at(-1)!.settled).toBe(true);
  });

  it('a place that turns away while moving falls back to the anchors; an area turned away at rest comes in at its anchor', () => {
    // 'front' is seen at a place facing +z; 'side' faced away (+x) at the last pass, so the pass did not see it.
    const front = {
      ...anchor('front', [0, 0, 1], [0, 0, 1]),
      alternatives: [{ point: [1, 0, 0] as Vec3, surfaceNormal: [1, 0, 0] as Vec3 }],
    };
    const side = anchor('side', [1, 0.2, 0], [1, 0, 0]);
    const { tracker, frames, advance, move, camera } = setup([front, side], { hiddenKeys: ['side'] });
    tracker.update();
    advance(REST_MS);
    tracker.update();
    expect(frames.at(-1)!.items.map((i) => i.key)).toEqual(['front']);
    // Turned to look from +x: the seen place of 'front' faces away, its alternative does not; 'side' was turned away
    // at rest (not hidden behind anything), so it shows at its anchor.
    move(6, 0, 0.01);
    advance(16);
    tracker.update();
    const items = frames.at(-1)!.items;
    expect(items.map((i) => i.key).sort()).toEqual(['front', 'side']);
    expect(items.find((i) => i.key === 'front')).toMatchObject(projected(camera, [1, 0, 0]));
  });

  /** Turns the camera around the y axis by `angle` (radians), looking at the origin. */
  const orbit = (camera: THREE.PerspectiveCamera, angle: number) => {
    camera.position.applyAxisAngle(new THREE.Vector3(0, 1, 0), angle);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
  };

  it('damping: a camera that keeps creeping by fractions of a pixel is at rest; the pass runs soon after the visible stop', () => {
    // OrbitControls' damping after a release: every 16 ms frame the turn shrinks to 0.8 of the last one, and the
    // matrices keep changing for about 200 frames (3.2 s) although nothing moves visibly after about 0.45 s.
    const { tracker, advance, camera, visible, frames } = setup([
      anchor('a', [0.5, 0, 0.5]),
      anchor('b', [-0.5, 0, 0.5]),
    ]);
    tracker.update();
    let step = 0.02; // about 7 px per frame at first
    let passedAt = -1;
    let left = 0;
    for (let frame = 1; frame <= 200; frame++) {
      orbit(camera, step);
      step *= 0.8;
      advance(16);
      tracker.update();
      if (passedAt < 0 && visible.mock.calls.length) passedAt = frame * 16;
    }
    for (let k = 0; k < 200; k++) left += 0.02 * 0.8 ** k;
    expect(left).toBeGreaterThan(0); // (the camera really moved all along)
    // The rest of the turn after frame 27 moves nothing by REST_PX: the pass comes REST_MS (+ a frame) later.
    expect(passedAt).toBeGreaterThan(0);
    expect(passedAt).toBeLessThanOrEqual(27 * 16 + REST_MS + 32);
    expect(visible).toHaveBeenCalledTimes(1);
    expect(frames.at(-1)!.settled).toBe(true);
  });

  it('a slow but steady turn adds up: it is movement, not rest – no pass runs while it lasts', () => {
    const { tracker, advance, camera, visible, frames } = setup([anchor('a', [0.5, 0, 0.5])]);
    tracker.update();
    const before = frames.at(-1)!.items[0]!.x;
    // About REST_PX / 2 per frame: never REST_PX between two frames, but 6 px in 2 s.
    for (let frame = 0; frame < 125; frame++) {
      orbit(camera, REST_PX / 2 / 362);
      advance(16);
      tracker.update();
    }
    expect(visible).not.toHaveBeenCalled();
    // (it moved several times REST_PX in all, every step below it)
    expect(Math.abs(frames.at(-1)!.items[0]!.x - before)).toBeGreaterThan(4 * REST_PX);
    advance(REST_MS);
    tracker.update();
    expect(visible).toHaveBeenCalledTimes(1);
  });

  it('the main anchor is taken from GOOD_FACING up, an alternative that faces more below it', () => {
    const area = (cosine: number) => ({
      // On the camera's axis: the cosine to the camera is exactly `cosine`.
      ...anchor('a', [0, 0, 0], [Math.sqrt(1 - cosine * cosine), 0, cosine]),
      alternatives: [{ point: [-0.5, 0, 0] as Vec3, surfaceNormal: [0, 0, 1] as Vec3 }],
    });
    const at = (cosine: number) => {
      const { tracker, frames } = setup([area(cosine)], { pass: false });
      tracker.update();
      return frames[0]!.items[0]!.x === 200 ? 'main' : 'alternative';
    };
    expect(at(GOOD_FACING + 0.02)).toBe('main');
    expect(at(GOOD_FACING - 0.02)).toBe('alternative');
    expect(at(0.2)).toBe('alternative');
  });

  it('without a pass (no WebGL read) the anchors place every dot and nothing is hidden', () => {
    const { tracker, frames, advance } = setup([anchor('a', [0, 0, 0]), anchor('b', [0.5, 0, 0])], { pass: false });
    tracker.update();
    advance(REST_MS + PASS_INTERVAL_MS);
    tracker.update();
    expect(
      frames
        .at(-1)!
        .items.map((i) => i.key)
        .sort(),
    ).toEqual(['a', 'b']);
    expect(frames.at(-1)!.settled ?? false).toBe(false);
  });
});

describe('#454 the frame brings the layout, and at rest the model’s outline from the same pass', () => {
  it('a settled frame has the outline of the pass; while the camera moves there is none; every frame has the layout', () => {
    const camera = new THREE.PerspectiveCamera(45, SIZE.width / SIZE.height, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    let clock = 0;
    const frames: CalloutFrame[] = [];
    const outline = { rows: () => null, cols: () => null };
    const a = anchor('a', [0.3, 0, 0]);
    const tracker = new CalloutTracker(
      {
        camera,
        size: () => SIZE,
        visible: () =>
          Object.assign(new Map<string, SeenArea>([['a', { point: a.point, normal: a.surfaceNormal }]]), { outline }),
      },
      (frame) => frames.push(frame),
      () => clock,
    );
    tracker.setAnchors([a]);
    tracker.update();
    expect(frames.at(-1)!.outline ?? null).toBeNull();
    expect(frames.at(-1)!.layout).toBe(layoutCallouts);
    clock += REST_MS;
    tracker.update();
    expect(frames.at(-1)!.settled).toBe(true);
    expect(frames.at(-1)!.outline).toBe(outline);
    camera.position.x += 0.5;
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    tracker.update();
    expect(frames.at(-1)!.settled).toBe(false);
    expect(frames.at(-1)!.outline ?? null).toBeNull();
    expect(frames.at(-1)!.layout).toBe(layoutCallouts);
  });
});

// Frames are drawn on demand: the tracker says whether it needs one more.
describe('CalloutTracker: further frames', () => {
  it('asks for them until the camera has rested and the pass has answered, then none', () => {
    const { tracker, advance, visible, move } = setup([anchor('a', [0, 0, 0])]);
    expect(tracker.update()).toBe(true);
    advance(REST_MS);
    expect(tracker.update()).toBe(false);
    expect(visible).toHaveBeenCalledTimes(1);
    expect(tracker.update()).toBe(false);

    move(3, 0, 5);
    expect(tracker.update()).toBe(true);
  });

  it('asks for none without a pass or without anchors', () => {
    expect(setup([anchor('a', [0, 0, 0])], { pass: false }).tracker.update()).toBe(false);
    expect(setup([]).tracker.update()).toBe(false);
  });
});

// A scene folded away: its canvas has no size, and comes back with the size it had.
describe('CalloutTracker: a canvas with no size for a while', () => {
  const folded = () => {
    const size = { ...SIZE };
    const camera = new THREE.PerspectiveCamera(45, SIZE.width / SIZE.height, 0.1, 100);
    camera.position.set(0, 0, 5);
    const a = anchor('a', [0, 0, 0]);
    const answers: ((seen: Seen) => void)[] = [];
    const visible = vi.fn(() => new Promise<Seen>((resolve) => answers.push(resolve)));
    const frames: CalloutFrame[] = [];
    let clock = 0;
    const tracker = new CalloutTracker(
      { camera, size: () => size, visible },
      (frame) => frames.push(frame),
      () => clock,
    );
    tracker.setAnchors([a]);
    const rest = () => {
      tracker.update();
      clock += PASS_INTERVAL_MS;
      tracker.update();
    };
    const answer = async () => {
      answers.at(-1)!(new Map([['a', { point: a.point, normal: a.surfaceNormal }]]));
      await Promise.resolve();
    };
    const fold = () => {
      size.width = size.height = 0;
      tracker.update();
      expect(frames.at(-1)!.items).toEqual([]);
      Object.assign(size, SIZE);
    };
    return { frames, visible, rest, answer, fold };
  };

  it('the dots are sent again when the size is back, though nothing else changed', async () => {
    const t = folded();
    t.rest();
    await t.answer();

    t.fold();
    t.rest();
    await t.answer();

    expect(t.frames.at(-1)).toMatchObject({ width: 400, settled: true, items: [{ key: 'a' }] });
  });

  it('a pass on its way when the size went is run again', async () => {
    const t = folded();
    t.rest();

    t.fold();
    t.rest();

    expect(t.visible).toHaveBeenCalledTimes(2);
    await t.answer();
    expect(t.frames.at(-1)).toMatchObject({ settled: true, items: [{ key: 'a' }] });
  });
});
