import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  CalloutTracker,
  OCCLUSION_INTERVAL_MS,
  PENDING_MS,
  PROBE_LIMIT,
  REST_MS,
  type CalloutFrame,
} from './CalloutTracker';
import { CALLOUT_LIMIT } from './calloutLayout';
import type { AreaAnchor } from './areaFocus';

// #286: the camera-dependent part of the callouts – projection onto the canvas, turned-away / off-canvas / hidden-by-
// the-model anchors, the limit of 12, and doing the work only when something changed. The occlusion test (a GPU depth
// test in the scene, a stand-in here) runs only when the camera is at rest.

const SIZE = { width: 400, height: 300 };

function setup(anchors: AreaAnchor[], options: { hiddenKeys?: string[]; hiddenAt?: string[] } = {}) {
  const camera = new THREE.PerspectiveCamera(45, SIZE.width / SIZE.height, 0.1, 100);
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  let clock = 0;
  const frames: CalloutFrame[] = [];
  const byPoint = new Map(anchors.map((a) => [a.point.join(','), a.key]));
  const probes: string[][] = [];
  const hidden = vi.fn((points: readonly THREE.Vector3[]) => {
    const keys = points.map((p) => byPoint.get([p.x, p.y, p.z].join(',')) ?? '?');
    probes.push(keys);
    return keys.map(
      (key, i) =>
        (options.hiddenKeys?.includes(key) ?? false) ||
        (options.hiddenAt?.includes([points[i]!.x, points[i]!.y, points[i]!.z].join(',')) ?? false),
    );
  });
  const tracker = new CalloutTracker(
    { camera, size: () => SIZE, hidden },
    (frame) => frames.push(frame),
    () => clock,
  );
  tracker.setAnchors(anchors);
  return {
    camera,
    tracker,
    frames,
    hidden,
    probes,
    advance: (ms: number) => void (clock += ms),
    move(x: number, y: number, z: number) {
      camera.position.set(x, y, z);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
    },
  };
}

const anchor = (
  key: string,
  point: [number, number, number],
  normal: [number, number, number] = [0, 0, 1],
  surface = 1,
) => ({ key, point, normal, surfaceNormal: normal, surface, triangles: 1 }) satisfies AreaAnchor;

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
    expect(frames.at(-1)!.items).toHaveLength(1);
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

  it('an anchor hidden behind the model (the depth test says so) gets no callout once the camera rests', () => {
    const { tracker, frames, advance } = setup([anchor('a', [0, 0, 0]), anchor('b', [0.5, 0, 0])], {
      hiddenKeys: ['a'],
    });
    tracker.update();
    // The first frame is shown at once (nothing is tested while the view is new); the test follows at rest.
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

  it('what the test hides makes room for the next area: 12 visible ones are shown while 16 face the camera', () => {
    const many = Array.from({ length: 16 }, (_v, i) =>
      anchor(`a${i}`, [-1.75 + (i % 8) * 0.5, -0.5 + Math.floor(i / 8) * 0.5, 0], [0, 0, 1], 100 - i),
    );
    const { tracker, frames, advance, probes } = setup(many, { hiddenKeys: ['a0', 'a1', 'a2'] });
    tracker.update();
    advance(REST_MS);
    tracker.update();
    const keys = frames.at(-1)!.items.map((i) => i.key);
    expect(keys).toHaveLength(CALLOUT_LIMIT);
    expect(keys).not.toContain('a0');
    expect(keys).toContain('a14');
    expect(keys).not.toContain('a15');
    // Bounded: no more than PROBE_LIMIT areas are tested in one go.
    expect(probes[0]!.length).toBeLessThanOrEqual(PROBE_LIMIT);
  });

  it('no occlusion test runs while the camera keeps moving; it runs once, after the camera rested', () => {
    const { tracker, advance, camera, hidden } = setup([anchor('a', [0, 0, 0])], { hiddenKeys: [] });
    tracker.update();
    // 16 ms frames for two seconds with the camera turning every frame: the test never runs.
    for (let i = 0; i < 125; i++) {
      camera.position.x += 0.01;
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      advance(16);
      tracker.update();
    }
    expect(hidden).not.toHaveBeenCalled();
    // Stopped: not at once, but after the camera has rested.
    advance(REST_MS - 1);
    tracker.update();
    expect(hidden).not.toHaveBeenCalled();
    advance(1);
    tracker.update();
    expect(hidden).toHaveBeenCalledTimes(1);
    // And no more while nothing changes.
    advance(5000);
    tracker.update();
    expect(hidden).toHaveBeenCalledTimes(1);
  });

  it('a camera that moves, stops and moves again is tested at most every 250 ms (about 4 a second)', () => {
    const { tracker, advance, camera, hidden } = setup([anchor('a', [0, 0, 0])], { hiddenKeys: [] });
    const nudge = () => {
      camera.position.x += 0.01;
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
    };
    tracker.update();
    // Short moves with a rest of 130 ms between: the interval, not the rest, limits the tests.
    let elapsed = 0;
    while (elapsed < 2000) {
      nudge();
      advance(16);
      tracker.update();
      advance(130);
      tracker.update();
      elapsed += 146;
    }
    expect(hidden.mock.calls.length).toBeGreaterThan(0);
    expect(hidden.mock.calls.length).toBeLessThanOrEqual(Math.ceil(elapsed / OCCLUSION_INTERVAL_MS) + 1);
  });

  it('while the camera moves the last occlusion result is kept (no flicker), and nothing is tested anew', () => {
    const { tracker, frames, advance, move, hidden } = setup([anchor('a', [0, 0, 0]), anchor('b', [0.5, 0, 0])], {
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
    expect(hidden).toHaveBeenCalledTimes(1);
  });

  describe('an occlusion test that answers later (the asynchronous GPU read)', () => {
    /** A tracker whose depth test is a promise the test settles by hand. */
    function lateSetup() {
      const base = setup([anchor('a', [0, 0, 0]), anchor('b', [0.5, 0, 0])]);
      const answers: ((hidden: boolean[]) => void)[] = [];
      const camera = base.camera;
      let clock = 0;
      const frames: CalloutFrame[] = [];
      const hidden = vi.fn(
        () =>
          new Promise<boolean[]>((resolve) => {
            answers.push(resolve);
          }),
      );
      const tracker = new CalloutTracker(
        { camera, size: () => SIZE, hidden },
        (frame) => frames.push(frame),
        () => clock,
      );
      tracker.setAnchors([anchor('a', [0, 0, 0]), anchor('b', [0.5, 0, 0])]);
      return {
        tracker,
        frames,
        hidden,
        answers,
        camera,
        advance: (ms: number) => void (clock += ms),
        keys: () => frames.at(-1)!.items.map((i) => i.key),
        flush: () => new Promise((resolve) => setTimeout(resolve, 0)),
      };
    }

    it('the frame is shown at once, the answer takes the hidden area out when it arrives, and no second test starts meanwhile', async () => {
      const { tracker, hidden, answers, advance, keys, flush } = lateSetup();
      tracker.update();
      advance(REST_MS);
      tracker.update();
      expect(hidden).toHaveBeenCalledTimes(1);
      expect(keys().sort()).toEqual(['a', 'b']);
      advance(PENDING_MS - REST_MS - 1);
      tracker.update();
      expect(hidden).toHaveBeenCalledTimes(1);
      answers[0]!([true, false]);
      await flush();
      expect(keys()).toEqual(['b']);
    });

    it('an answer for a camera that has moved since is dropped, the view at rest is tested again', async () => {
      const { tracker, hidden, answers, advance, keys, flush, camera } = lateSetup();
      tracker.update();
      advance(REST_MS);
      tracker.update();
      camera.position.x += 0.3;
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      advance(16);
      tracker.update();
      answers[0]!([true, true]);
      await flush();
      expect(keys().sort()).toEqual(['a', 'b']);
      // The stale answer must not have been kept either: a further small move shows both areas again.
      camera.position.x += 0.01;
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      advance(16);
      tracker.update();
      expect(keys().sort()).toEqual(['a', 'b']);
      advance(REST_MS + OCCLUSION_INTERVAL_MS);
      tracker.update();
      expect(hidden).toHaveBeenCalledTimes(2);
    });

    it('a test that never answers does not hold the labels back: they show by facing, and the test is tried again', () => {
      const { tracker, hidden, advance, keys } = lateSetup();
      tracker.update();
      expect(keys().sort()).toEqual(['a', 'b']);
      advance(REST_MS);
      tracker.update();
      expect(hidden).toHaveBeenCalledTimes(1);
      advance(PENDING_MS - REST_MS);
      tracker.update();
      expect(hidden).toHaveBeenCalledTimes(1);
      advance(REST_MS);
      tracker.update();
      expect(keys().sort()).toEqual(['a', 'b']);
      advance(OCCLUSION_INTERVAL_MS);
      tracker.update();
      expect(hidden).toHaveBeenCalledTimes(2);
    });

    it('cancelling (leaving, the callouts off) drops the answer', async () => {
      const { tracker, answers, advance, keys, flush } = lateSetup();
      tracker.update();
      advance(REST_MS);
      tracker.update();
      tracker.cancel();
      answers[0]!([true, true]);
      await flush();
      expect(keys().sort()).toEqual(['a', 'b']);
    });
  });

  it('a ring area whose main anchor is on the far side is labelled at the alternative that faces the camera', () => {
    const ring = {
      ...anchor('ring', [0.8, 0, -1], [0, 0, -1]),
      alternatives: [
        { point: [-0.8, 0, 1] as [number, number, number], surfaceNormal: [0, 0, 1] as [number, number, number] },
        { point: [0.5, 0, 1] as [number, number, number], surfaceNormal: [0.2, 0, 1] as [number, number, number] },
      ],
    };
    const { tracker, frames, probes } = setup([ring], { hiddenKeys: [] });
    tracker.update();
    // The most facing place is chosen: the alternative on the near side (x < 0 on the screen), not the far one.
    expect(frames[0]!.items).toHaveLength(1);
    expect(frames[0]!.items[0]!.x).toBeLessThan(200);
    expect(probes).toHaveLength(0);
  });

  it('the main anchor is kept while it faces the camera, whatever the alternatives', () => {
    const area = {
      ...anchor('a', [0.5, 0, 0], [0, 0, 1]),
      alternatives: [
        { point: [-0.5, 0, 0] as [number, number, number], surfaceNormal: [0, 0, 1] as [number, number, number] },
      ],
    };
    const { tracker, frames } = setup([area]);
    tracker.update();
    expect(frames[0]!.items[0]!.x).toBeGreaterThan(200);
  });

  it('the occlusion test looks at the place the label is attached to, not at the main anchor on the far side', () => {
    const ring = {
      ...anchor('ring', [0.8, 0, -1], [0, 0, -1]),
      alternatives: [
        { point: [-0.8, 0, 1] as [number, number, number], surfaceNormal: [0, 0, 1] as [number, number, number] },
      ],
    };
    // The main point is behind the model (the probe says hidden there); the alternative in front is visible.
    const { tracker, frames, probes, advance } = setup([ring], { hiddenAt: ['0.8,0,-1'] });
    tracker.update();
    advance(REST_MS);
    tracker.update();
    // (the stand-in knows only main points: the alternative it is asked about is the unknown '?')
    expect(probes).toEqual([['?']]);
    expect(frames.at(-1)!.items.map((i) => i.key)).toEqual(['ring']);
    expect(frames.at(-1)!.items[0]!.x).toBeLessThan(200);
    // And the label of a place the probe does hide is dropped (the test really tests that place).
    const hiddenFront = setup([ring], { hiddenAt: ['-0.8,0,1'] });
    hiddenFront.tracker.update();
    hiddenFront.advance(REST_MS);
    hiddenFront.tracker.update();
    expect(hiddenFront.frames.at(-1)!.items).toEqual([]);
  });

  it('the main place is taken while it faces the camera well enough, even when another one faces more', () => {
    const half = Math.SQRT1_2;
    const area = {
      ...anchor('a', [0.5, 0, 0], [half, 0, half]),
      alternatives: [
        { point: [-0.5, 0, 0] as [number, number, number], surfaceNormal: [0, 0, 1] as [number, number, number] },
      ],
    };
    const { tracker, frames } = setup([area]);
    tracker.update();
    expect(frames[0]!.items[0]!.x).toBeGreaterThan(200);
  });

  it('turning the view around a ring keeps the label in place while it still faces the camera: no jumping back and forth', () => {
    const PLACES = 8;
    const at = (i: number) => {
      const angle = (i / PLACES) * 2 * Math.PI;
      return [Math.cos(angle), 0, Math.sin(angle)] as [number, number, number];
    };
    const ring = {
      ...anchor('ring', at(0), at(0)),
      alternatives: Array.from({ length: PLACES - 1 }, (_v, k) => ({ point: at(k + 1), surfaceNormal: at(k + 1) })),
    };
    const { tracker, move } = setup([ring]);
    const place = () => (tracker as unknown as { places: Map<string, number> }).places.get('ring');
    const facingOf = (i: number, theta: number) => {
      const [x, , z] = at(i);
      return (
        (x * (5 * Math.cos(theta) - x) + z * (5 * Math.sin(theta) - z)) /
        Math.hypot(5 * Math.cos(theta) - x, 5 * Math.sin(theta) - z)
      );
    };
    const chosen: number[] = [];
    for (let degrees = 0; degrees <= 360; degrees++) {
      const theta = (degrees * Math.PI) / 180;
      move(5 * Math.cos(theta), 0, 5 * Math.sin(theta));
      tracker.update();
      const now = place();
      const before = chosen.at(-1);
      if (now !== undefined && before !== undefined && now !== before)
        // A switch is only allowed once the place it leaves has turned away.
        expect(facingOf(before, theta), `switch at ${degrees} degrees`).toBeLessThan(0.35);
      if (now !== undefined) chosen.push(now);
    }
    const switches = chosen.filter((c, i) => i > 0 && c !== chosen[i - 1]).length;
    expect(switches).toBeLessThanOrEqual(PLACES);
    // No A, B, A within a few degrees.
    for (let i = 3; i < chosen.length; i++)
      expect(
        [chosen[i], chosen[i - 1], chosen[i - 2], chosen[i - 3]].filter((c, j, all) => all.indexOf(c) === j).length,
      ).toBeLessThan(4);
    for (let i = 2; i < chosen.length; i++) if (chosen[i] === chosen[i - 2]) expect(chosen[i - 1]).toBe(chosen[i]);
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
    // The one occlusion test after the view has rested is part of getting started.
    advance(REST_MS);
    tracker.update();
    const projected = project.mock.calls.length;
    for (let i = 0; i < 20; i++) {
      advance(1000);
      tracker.update();
    }
    expect(frames).toHaveLength(1);
    expect(project.mock.calls.length).toBe(projected);

    camera.position.x += 0.5;
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    tracker.update();
    expect(frames).toHaveLength(2);
    expect(frames[1]!.items[0]!.x).not.toBe(frames[0]!.items[0]!.x);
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
