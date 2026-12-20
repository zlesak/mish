import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStageControl, type StageAnchor } from '../../src/scene/StageControl';

// #295: the controls of the landing page's stage on real three objects (no renderer): horizontal turn only, slow
// self-rotation that rests while dragged, and the projection of label points (hidden when turned away or occluded).
function setup(model: THREE.Object3D | null = null) {
  const canvas = document.createElement('canvas');
  const camera = new THREE.PerspectiveCamera(45, 1.6, 0.01, 100);
  camera.position.set(0, 0, 4);
  const controls = new OrbitControls(camera, canvas);
  controls.update();
  const stage = createStageControl({
    camera,
    controls,
    canvas,
    getModel: () => model,
    pause: vi.fn(),
    resume: vi.fn(),
  });
  return { canvas, camera, controls, ...stage };
}
const front: StageAnchor = { point: [0, 0, 1], normal: [0, 0, 1] };
const back: StageAnchor = { point: [0, 0, -1], normal: [0, 0, -1] };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('stage control (#295)', () => {
  it('locks to a horizontal turn: no zoom, no pan, the polar angle fixed at the requested tilt, touch-action pan-y', () => {
    const { control, controls, canvas, camera } = setup();
    control.lockToHorizontalTurn({ tiltDegrees: 35, distanceScale: 0.5 });
    expect(controls.enableZoom).toBe(false);
    expect(controls.enablePan).toBe(false);
    expect(controls.minPolarAngle).toBeCloseTo(controls.maxPolarAngle, 6);
    expect(THREE.MathUtils.radToDeg(Math.PI / 2 - controls.minPolarAngle)).toBeCloseTo(35, 4);
    expect(camera.position.length()).toBeCloseTo(2, 4);
    expect(canvas.style.touchAction).toBe('pan-y');
  });

  it('keeps the azimuth when it locks (nothing visibly turns)', () => {
    const { control, camera } = setup();
    camera.position.set(-1.8, 0.6, 2.9);
    const before = Math.atan2(camera.position.x, camera.position.z);
    control.lockToHorizontalTurn({ tiltDegrees: 30 });
    expect(Math.atan2(camera.position.x, camera.position.z)).toBeCloseTo(before, 6);
  });

  it('turns by itself at the requested pace, and not at all with null (reduced motion)', () => {
    const { control, controls } = setup();
    control.autoRotate(40);
    expect(controls.autoRotate).toBe(true);
    expect(controls.autoRotateSpeed).toBeCloseTo(1.5, 6);
    control.autoRotate(null);
    expect(controls.autoRotateSpeed).toBe(0);
  });

  it('40 s per turn whatever the display rate: 60 Hz and 120 Hz frames with their deltas give one turn each', () => {
    for (const hz of [60, 120]) {
      const { control, controls, camera } = setup();
      camera.position.set(0, 0, 4);
      controls.update();
      control.autoRotate(40);
      let turned = 0;
      let previous = Math.atan2(camera.position.x, camera.position.z);
      for (let frame = 0; frame < 40 * hz; frame++) {
        controls.update(1 / hz);
        const angle = Math.atan2(camera.position.x, camera.position.z);
        turned += Math.atan2(Math.sin(angle - previous), Math.cos(angle - previous));
        previous = angle;
      }
      expect(Math.abs(turned) / (2 * Math.PI), `${hz} Hz`).toBeCloseTo(1, 2);
    }
  });

  it('rests while the user drags and turns again a moment after the release', () => {
    const { control, controls } = setup();
    control.autoRotate(40, 2500);
    controls.dispatchEvent({ type: 'start' });
    expect(controls.autoRotateSpeed).toBe(0);
    controls.dispatchEvent({ type: 'end' });
    vi.advanceTimersByTime(2400);
    expect(controls.autoRotateSpeed).toBe(0);
    vi.advanceTimersByTime(200);
    expect(controls.autoRotateSpeed).toBeCloseTo(1.5, 6);
  });

  it('a second drag within the pause keeps it resting', () => {
    const { control, controls } = setup();
    control.autoRotate(40, 1000);
    controls.dispatchEvent({ type: 'start' });
    controls.dispatchEvent({ type: 'end' });
    vi.advanceTimersByTime(800);
    controls.dispatchEvent({ type: 'start' });
    vi.advanceTimersByTime(5000);
    expect(controls.autoRotateSpeed).toBe(0);
  });

  it('reduced motion stays still after the pause too (the manual turn is kept, the self-rotation is not)', () => {
    const { control, controls } = setup();
    control.autoRotate(null, 100);
    controls.dispatchEvent({ type: 'start' });
    controls.dispatchEvent({ type: 'end' });
    vi.advanceTimersByTime(500);
    expect(controls.autoRotateSpeed).toBe(0);
  });

  it('projects a point facing the camera onto the canvas (x, y as fractions) and marks it visible', () => {
    const { control, camera } = setup();
    camera.updateMatrixWorld();
    const p = control.project(front);
    expect(p.visible).toBe(true);
    expect(p.x).toBeCloseTo(0.5, 5);
    expect(p.y).toBeCloseTo(0.5, 5);
  });

  it('hides a point that faces away from the camera', () => {
    const { control, camera } = setup();
    camera.updateMatrixWorld();
    const p = control.project({ point: [0, 0, 1], normal: [0, 0, -1] });
    expect(p.visible).toBe(false);
  });

  it('hides a point behind another part of the model (occlusion), and shows it when nothing is in front', () => {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    wall.position.z = 2;
    wall.updateMatrixWorld();
    const group = new THREE.Group();
    group.add(wall);
    const { control, camera } = setup(group);
    camera.updateMatrixWorld();
    expect(control.project(front).visible).toBe(false);
    wall.position.z = -3;
    wall.updateMatrixWorld();
    vi.advanceTimersByTime(500); // the occlusion test is throttled
    expect(control.project(front).visible).toBe(true);
    expect(control.project(back).visible).toBe(false);
  });

  it('calls frame listeners until they are removed or the control is disposed', () => {
    const { control, frame, dispose } = setup();
    const a = vi.fn();
    const b = vi.fn();
    const stopA = control.onFrame(a);
    control.onFrame(b);
    frame();
    stopA();
    frame();
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 2]);
    dispose();
    frame();
    expect(b.mock.calls.length).toBe(2);
  });

  it('pauses and resumes the render loop through the scene, not after dispose', () => {
    const canvas = document.createElement('canvas');
    const camera = new THREE.PerspectiveCamera();
    const controls = new OrbitControls(camera, canvas);
    const pause = vi.fn();
    const resume = vi.fn();
    const { control, dispose } = createStageControl({ camera, controls, canvas, getModel: () => null, pause, resume });
    control.setPaused(true);
    control.setPaused(false);
    expect([pause.mock.calls.length, resume.mock.calls.length]).toEqual([1, 1]);
    dispose();
    control.setPaused(true);
    expect(pause.mock.calls.length).toBe(1);
  });
});
