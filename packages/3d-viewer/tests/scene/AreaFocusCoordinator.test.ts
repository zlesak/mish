import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { AreaFocus, FocusView } from '../../src/scene/areaFocus';
import { AREA_FOCUSED_MARK, AreaFocusCoordinator, type AreaFocusDeps } from '../../src/scene/AreaFocusCoordinator';
import { Model } from '../../src/scene/Model';

const VIEW: FocusView = { fovY: Math.PI / 4, aspect: 0.5, minDistance: 0.01, maxDistance: 100 };
const RED = { modelId: 'model-1', textureId: 'mask', color: '#ff0000' };
const GREEN = { modelId: 'model-1', textureId: 'mask', color: '#00ff00' };

function focusAt(target: [number, number, number], extra: Partial<AreaFocus> = {}): AreaFocus {
  return {
    target,
    look: target,
    framing: { modelRadius: 1, depth: 0, window: 0.5, compact: 0, reach: [] },
    normal: [0, 0, 1],
    direction: [0, 0, 1],
    distance: 2,
    position: [target[0], target[1], target[2] + 2],
    radius: 0.5,
    parts: 1,
    triangles: 10,
    occluded: false,
    occlusion: 0,
    occluders: [],
    ...extra,
  };
}

/** A coordinator on a rig that records its flights; `land` arrives the last one. */
function createCoordinator() {
  const flights: { position: THREE.Vector3; target: THREE.Vector3; onArrive: () => void }[] = [];
  /** Camera inputs so far. */
  const input = { count: 0 };
  const rig = {
    camera: new THREE.PerspectiveCamera() as THREE.PerspectiveCamera | null,
    flyTo: vi.fn((position: THREE.Vector3, target: THREE.Vector3, onArrive?: () => void) => {
      flights.push({ position, target, onArrive: onArrive! });
    }),
    focusView: vi.fn((): FocusView | null => VIEW),
    // Like the rig's: what counts is the input since it was taken.
    sinceRequest: vi.fn(() => {
      const taken = input.count;
      return () => input.count === taken;
    }),
  };
  const host = { onAreaFocus: vi.fn<NonNullable<AreaFocusDeps['host']['onAreaFocus']>>() };
  const model = vi.fn((): Model | null => new Model('model-1', '/model.glb'));
  const cancel = vi.fn();
  const start = vi.fn();
  const scene = new AbortController();
  const coordinator = new AreaFocusCoordinator({ rig, host, model, cancel, start, signal: scene.signal });
  const land = () => flights.at(-1)!.onArrive();
  const targets = () => flights.map((flight) => flight.target.toArray());
  /** A highlight of `selected` whose focus is already computed. */
  const highlight = async (
    focus: AreaFocus | null,
    selected: typeof RED | null = RED,
    options: { correct?: AreaFocus | null; keepView?: boolean } = {},
  ) => {
    coordinator.highlight()(
      {
        focus: Promise.resolve(focus),
        correctFocus: options.correct !== undefined ? Promise.resolve(options.correct) : undefined,
      },
      selected,
      options.correct !== undefined ? GREEN : null,
      options.keepView ?? false,
    );
    await coordinator.settled();
  };
  const marks = () => (performance.getEntriesByName(AREA_FOCUSED_MARK) as PerformanceMark[]).map((mark) => mark.detail);
  performance.clearMarks(AREA_FOCUSED_MARK);
  return { coordinator, rig, host, model, cancel, start, scene, input, flights, targets, land, highlight, marks };
}

/** A highlight whose focus `resolve` delivers. */
function pending(coordinator: AreaFocusCoordinator) {
  let resolve: (focus: AreaFocus) => void = () => undefined;
  const focus = new Promise<AreaFocus | null>((done) => (resolve = done));
  coordinator.highlight()({ focus }, RED, null, false);
  return async () => {
    resolve(focusAt([1, 1, 1]));
    await coordinator.settled();
  };
}

describe('#268 the view the focus is computed for', () => {
  it("is the rig's, and none for a host without area focus (read when it applies)", () => {
    const { coordinator, host } = createCoordinator();
    expect(coordinator.view()).toEqual(VIEW);
    Object.assign(host, { noAreaFocus: true });
    expect(coordinator.view()).toBeNull();
  });
});

describe('#268 the flight to a highlighted area', () => {
  it('flies to the computed focus, tells the host what hides it, and marks the arrival', async () => {
    const { coordinator, host, flights, land, highlight, marks } = createCoordinator();
    const occluders = ['lebka'];
    await highlight(focusAt([0, 1, 0], { occluded: true, occlusion: 0.5, occluders }));
    expect(flights[0]!.position.toArray()).toEqual([0, 1, 2]);
    expect(flights[0]!.target.toArray()).toEqual([0, 1, 0]);
    expect(host.onAreaFocus).toHaveBeenCalledWith({ ...RED, occluded: true, occlusion: 0.5, occluders: ['lebka'] });
    expect(host.onAreaFocus.mock.calls[0]![0].occluders).not.toBe(occluders);
    expect(marks()).toEqual([]);
    land();
    expect(marks()).toEqual([{ ...RED, occluded: true, occlusion: 0.5, occluders: 1 }]);
    expect(coordinator.last()).toEqual({ ...RED, focus: expect.objectContaining({ target: [0, 1, 0] }) });
  });

  it('camera input since the highlight was asked for keeps the view; the focus is kept', async () => {
    const { coordinator, rig, input, flights } = createCoordinator();
    // Asked for, the highlight not drawn yet.
    const drawn = coordinator.highlight();
    expect(rig.sinceRequest).toHaveBeenCalledTimes(1);
    input.count++;
    drawn({ focus: Promise.resolve(focusAt([1, 1, 1])) }, RED, null, false);
    await coordinator.settled();
    expect(flights).toHaveLength(0);
    expect(coordinator.last()).toMatchObject(RED);
  });

  it('a highlight drawn again keeps the view', async () => {
    const { coordinator, flights, highlight } = createCoordinator();
    await highlight(focusAt([1, 1, 1]), RED, { keepView: true });
    expect(flights).toHaveLength(0);
    expect(coordinator.last()).toMatchObject(RED);
  });

  it('a result opens with its correct area in view and keeps the selected one', async () => {
    const { coordinator, targets, highlight } = createCoordinator();
    await highlight(focusAt([1, 0, 0]), RED, { correct: focusAt([0, 0, -1]) });
    expect(targets()).toEqual([[0, 0, -1]]);
    expect(coordinator.last()).toMatchObject(RED);
  });

  it.each([
    ['flies to it', false, [[0, 0, -1]]],
    ['keeps the view when drawn again', true, []],
  ])('a result without an answer keeps the correct area and %s', async (_name, keepView, flown) => {
    const { coordinator, targets, highlight } = createCoordinator();
    await highlight(null, null, { correct: focusAt([0, 0, -1]), keepView });
    expect(targets()).toEqual(flown);
    expect(coordinator.last()).toMatchObject(GREEN);
  });

  it('no focus (no triangle shows the area, or none computed): nothing flies and nothing is kept', async () => {
    const { coordinator, flights, highlight } = createCoordinator();
    await highlight(null);
    await highlight(null, null, { correct: null });
    coordinator.highlight()({}, RED, null, false);
    expect(flights).toHaveLength(0);
    expect(coordinator.last()).toBeNull();
  });

  it('a computation that fails settles without a flight', async () => {
    const { coordinator, flights } = createCoordinator();
    coordinator.highlight()({ focus: Promise.reject(new Error('worker')) }, RED, null, false);
    await expect(coordinator.settled()).resolves.toBeUndefined();
    expect(flights).toHaveLength(0);
  });

  it.each([
    ['a newer highlight', (c: AreaFocusCoordinator) => void c.highlight()],
    ['the scene left the area', (c: AreaFocusCoordinator) => c.drop()],
  ])('a focus computed late never flies after %s, nor is it kept', async (_name, change) => {
    const { coordinator, host, flights } = createCoordinator();
    const answer = pending(coordinator);
    change(coordinator);
    await answer();
    expect(flights).toHaveLength(0);
    expect(host.onAreaFocus).not.toHaveBeenCalled();
    expect(coordinator.last()).toBeNull();
  });

  it('leaving the area stops the computation', () => {
    const { coordinator, cancel } = createCoordinator();
    coordinator.drop();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('without a camera nothing flies or is said', async () => {
    const { coordinator, rig, host, highlight } = createCoordinator();
    rig.camera = null;
    await highlight(focusAt([1, 1, 1]));
    expect(rig.flyTo).not.toHaveBeenCalled();
    expect(host.onAreaFocus).not.toHaveBeenCalled();
    expect(coordinator.last()).toBeNull();
  });

  it("after the scene's end nothing flies, is said or marked", async () => {
    const { coordinator, host, scene, flights, land, highlight, marks } = createCoordinator();
    await highlight(focusAt([1, 1, 1])); // flying when the scene ends
    const answer = pending(coordinator);
    scene.abort();
    land();
    await answer();
    expect(marks()).toEqual([]);
    expect(flights).toHaveLength(1);
    expect(host.onAreaFocus).toHaveBeenCalledTimes(1);
    expect(coordinator.focusArea('model-1', 'mask', '#ff0000')).toBe(false);
  });

  it('gives a copy of the last focus', async () => {
    const { coordinator, highlight } = createCoordinator();
    expect(coordinator.last()).toBeNull();
    await highlight(focusAt([1, 1, 1]));
    const copy = coordinator.last()!;
    copy.color = '#000000';
    copy.focus.radius = 9;
    expect(coordinator.last()).toMatchObject({ color: '#ff0000', focus: { radius: 0.5 } });
  });
});

describe('#879 the flight made again once the view has its size', () => {
  it('goes to the correct area of a result and keeps the selected one for "Zaměřit oblast"', async () => {
    const { coordinator, highlight, targets } = createCoordinator();
    await highlight(focusAt([1, 0, 0]), RED, { correct: focusAt([0, 1, 0]) });
    coordinator.refit();
    expect(targets()).toEqual([
      [0, 1, 0],
      [0, 1, 0],
    ]);
    expect(coordinator.focusArea(RED.modelId, RED.textureId, RED.color)).toBe(true);
    expect(targets().at(-1)).toEqual([1, 0, 0]);
  });

  it('does nothing once the area is left', async () => {
    const { coordinator, highlight, flights } = createCoordinator();
    await highlight(focusAt([1, 0, 0]));
    coordinator.drop();
    coordinator.refit();
    expect(flights).toHaveLength(1);
  });
});

describe('#268 "Zaměřit oblast"', () => {
  it('flies back from the distance that fits the current view, and starts the loop', async () => {
    const { coordinator, host, flights, start, highlight } = createCoordinator();
    await highlight(focusAt([0, 0, -1]), RED, { keepView: true });
    expect(start).not.toHaveBeenCalled();
    expect(coordinator.focusArea('model-1', 'mask', '#FF0000')).toBe(true);
    // The narrower, horizontal half field of view takes in half of the focus's window (0.5).
    expect(flights[0]!.position.toArray()).toEqual([0, 0, -1 + 0.25 / (Math.tan(Math.PI / 8) * 0.5)]);
    expect(flights[0]!.target.toArray()).toEqual([0, 0, -1]);
    expect(host.onAreaFocus).toHaveBeenCalledWith(expect.objectContaining(RED));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('keeps the computed distance without a view', async () => {
    const { coordinator, rig, flights, highlight } = createCoordinator();
    await highlight(focusAt([0, 0, -1]), RED, { keepView: true });
    rig.focusView.mockReturnValue(null);
    coordinator.focusArea('model-1', 'mask', '#ff0000');
    expect(flights[0]!.position.toArray()).toEqual([0, 0, 1]);
  });

  it.each([
    ['another model', ['model-2', 'mask', '#ff0000']],
    ['another texture', ['model-1', 'other', '#ff0000']],
    ['another colour', ['model-1', 'mask', '#00ff00']],
  ] as const)('does nothing for %s', async (_name, [modelId, textureId, color]) => {
    const { coordinator, flights, start, highlight } = createCoordinator();
    await highlight(focusAt([1, 1, 1]), RED, { keepView: true });
    expect(coordinator.focusArea(modelId, textureId, color)).toBe(false);
    expect(flights).toHaveLength(0);
    expect(start).not.toHaveBeenCalled();
  });

  it('does nothing for a model on screen that was not the highlighted one', async () => {
    const { coordinator, model, highlight } = createCoordinator();
    await highlight(focusAt([1, 1, 1]));
    model.mockReturnValue(new Model('model-2', '/model-2.glb'));
    expect(coordinator.focusArea('model-2', 'mask', '#ff0000')).toBe(false);
  });

  it('does nothing before a highlight, or while another model is on screen', async () => {
    const { coordinator, model, highlight } = createCoordinator();
    expect(coordinator.focusArea('model-1', 'mask', '#ff0000')).toBe(false);
    await highlight(focusAt([1, 1, 1]));
    model.mockReturnValue(new Model('model-2', '/model-2.glb'));
    expect(coordinator.focusArea('model-1', 'mask', '#ff0000')).toBe(false);
    model.mockReturnValue(null);
    expect(coordinator.focusArea('model-1', 'mask', '#ff0000')).toBe(false);
  });
});
