import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStageControl, type StageAnchor } from '../../src/scene/StageControl';

// #295, #611: the camera of the landing page's stage on real three objects (no renderer): shots flown to, the
// visitor's own turn, and the projection of label points (hidden when turned away or occluded).
function setup(model: THREE.Object3D | null = null) {
  const canvas = document.createElement('canvas');
  const camera = new THREE.PerspectiveCamera(45, 1.6, 0.01, 100);
  camera.position.set(0, 0, 4);
  const controls = new OrbitControls(camera, canvas);
  controls.update();
  const scene = new THREE.Scene();
  const stage = createStageControl({
    camera,
    controls,
    canvas,
    scene,
    getModel: () => model,
    pause: vi.fn(),
    resume: vi.fn(),
  });
  return { canvas, camera, controls, scene, ...stage };
}
const cube = () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
const front: StageAnchor = { point: [0, 0, 1], normal: [0, 0, 1], occlude: true };
const back: StageAnchor = { point: [0, 0, -1], normal: [0, 0, -1], occlude: true };

beforeEach(() => vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'Date'] }));
afterEach(() => vi.useRealTimers());

describe('stage control (#295)', () => {
  it('takes the camera over: orbit controls off, touch-action pan-y, lit so the shape shows', () => {
    const { control, controls, canvas, scene } = setup();
    scene.add(new THREE.AmbientLight());
    control.take();
    control.take();
    expect(controls.enabled).toBe(false);
    expect(canvas.style.touchAction).toBe('pan-y');
    expect(scene.children.filter((child) => (child as THREE.AmbientLight).isAmbientLight)).toHaveLength(0);
    expect(scene.children.filter((child) => (child as THREE.Light).isLight)).toHaveLength(3);
  });

  it('jumps to a shot, then flies to the next one over time', () => {
    const { control, camera, beforeRender } = setup(cube());
    control.take();
    control.setShot({ size: 1 }, { jump: true });
    beforeRender();
    const front = camera.position.clone();
    expect([front.x, front.y]).toEqual([0, 0]);
    expect(front.z).toBeGreaterThan(0);
    control.setShot({ size: 1, direction: [1, 0, 0] });
    vi.advanceTimersByTime(16);
    beforeRender();
    expect(camera.position.x).toBeGreaterThan(0);
    expect(camera.position.z).toBeGreaterThan(0);
    for (let i = 0; i < 300; i++) {
      vi.advanceTimersByTime(16);
      beforeRender();
    }
    expect(camera.position.x).toBeCloseTo(front.z, 3);
    expect(camera.position.z).toBeCloseTo(0, 3);
  });

  it('the visitor’s turn moves the camera and the next shot drops it; only a swaying shot moves by itself', () => {
    const { control, camera, beforeRender } = setup(cube());
    const run = (frames: number) => {
      for (let i = 0; i < frames; i++) {
        vi.advanceTimersByTime(16);
        beforeRender();
      }
      return camera.position.x;
    };
    control.setShot({ size: 1 }, { jump: true });
    expect(run(100)).toBeCloseTo(0, 6);
    control.turn(0.5, 0);
    expect(run(300)).toBeGreaterThan(0.1);
    control.setShot({ size: 1 });
    expect(run(300)).toBeCloseTo(0, 3);
    control.setShot({ size: 1, sway: true });
    expect(Math.abs(run(100))).toBeGreaterThan(0.01);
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
    const { control, dispose } = createStageControl({
      camera,
      controls,
      canvas,
      scene: new THREE.Scene(),
      getModel: () => null,
      pause,
      resume,
    });
    control.setPaused(true);
    control.setPaused(false);
    expect([pause.mock.calls.length, resume.mock.calls.length]).toEqual([1, 1]);
    dispose();
    control.setPaused(true);
    expect(pause.mock.calls.length).toBe(1);
  });
});
