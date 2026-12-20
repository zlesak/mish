import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneSetup } from '../../src/scene/SceneSetup';

vi.mock('three/addons/controls/OrbitControls.js', () => {
  class OrbitControlsMock {
    camera: THREE.PerspectiveCamera;
    domElement: HTMLElement;
    enabled = false;
    minDistance = 0;
    maxDistance = 0;
    autoRotate = false;
    enableZoom = false;
    zoomToCursor = false;
    autoRotateSpeed = 0;
    enableDamping = false;
    dampingFactor = 0;
    enablePan = false;
    screenSpacePanning = false;
    touches: Record<string, number> = {};
    target = new THREE.Vector3();
    update = vi.fn();

    constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement) {
      this.camera = camera;
      this.domElement = domElement;
    }
  }

  return { OrbitControls: OrbitControlsMock };
});

describe('SceneSetup', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('creates camera and ambient light with expected defaults', () => {
    const camera = SceneSetup.createCamera();
    const light = SceneSetup.createAmbientLight();

    expect(camera.position.toArray()).toEqual([-1.8, 0.6, 2.7]);
    expect(light.color.getHex()).toBe(0xffffff);
    expect(light.intensity).toBe(5);
  });

  it('creates scene without a background, so the token colour of the container shows through', () => {
    // The old scene loaded a 4.5 MB BMP skybox from the Vaadin app on every visit; a cube map is now only an option
    // of setBackground (a host serves its files).
    const scene = SceneSetup.createScene();

    expect(scene.background).toBeNull();
  });

  it('creates orbit controls with expected interaction settings', async () => {
    const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
    const canvas = document.createElement('canvas');
    const camera = new THREE.PerspectiveCamera();

    const controls = SceneSetup.createControls(camera, canvas);

    expect(controls).toBeInstanceOf(OrbitControls);
    expect(controls.enabled).toBe(true);
    expect(controls.minDistance).toBe(2);
    expect(controls.maxDistance).toBe(10);
    expect(controls.autoRotate).toBe(true);
    expect(controls.zoomToCursor).toBe(true);
    expect(controls.enableDamping).toBe(true);
    expect(controls.update as unknown as ReturnType<typeof vi.fn>).toHaveBeenCalledTimes(1);
  });

  it('#268 one finger rotates, two fingers zoom and pan; panning moves in the plane of the screen', () => {
    const controls = SceneSetup.createControls(new THREE.PerspectiveCamera(), document.createElement('canvas'));

    expect(controls.enablePan).toBe(true);
    expect(controls.screenSpacePanning).toBe(true);
    expect(controls.touches).toEqual({ ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN });
  });

  it('#268 fits the box seen from a given direction (preset views), not from the current camera direction', () => {
    const camera = new THREE.PerspectiveCamera(45, 1);
    camera.position.set(4, 4, 4);
    const controls = { target: new THREE.Vector3(0, 0, 0) } as never;
    const box = new THREE.Box3(new THREE.Vector3(9, -1, -1), new THREE.Vector3(11, 1, 1));

    const { center, targetPos } = SceneSetup.fitCameraToBox(camera, controls, box, 1.2, new THREE.Vector3(0, 0, 1));

    expect(center.toArray()).toEqual([10, 0, 0]);
    const direction = targetPos.clone().sub(center).normalize();
    expect(direction.toArray().map((n) => Math.round(n * 1e6) / 1e6)).toEqual([0, 0, 1]);
  });

  it('fits camera to box using current camera direction and fallback direction', () => {
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.25, 50);
    camera.position.set(4, 4, 4);
    const controls = { target: new THREE.Vector3(0, 0, 0) } as never;
    const box = new THREE.Box3(new THREE.Vector3(-1, -2, -1), new THREE.Vector3(1, 2, 1));

    const result = SceneSetup.fitCameraToBox(camera, controls, box, 1.4);

    expect(result.center.toArray()).toEqual([0, 0, 0]);
    expect(result.targetPos.distanceTo(result.center)).toBeGreaterThan(0);

    camera.position.set(0, 0, 0);
    const fallback = SceneSetup.fitCameraToBox(camera, controls, box);
    expect(fallback.targetPos.distanceTo(fallback.center)).toBeGreaterThan(0);
  });
});
