import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DEFAULT_CAMERA_POSITION, DEFAULT_TARGET } from './CameraActions';

/** Factories of the Three.js objects of one scene (ported from the old `utils/SceneSetup.ts`). */
export const SceneSetup = {
  /** Perspective camera for model viewing; near/far are adapted to the model size after loading. */
  createCamera(
    fov = 45,
    aspect = window.innerWidth / Math.max(window.innerHeight, 1),
    near = 0.001,
    far = 20000,
  ): THREE.PerspectiveCamera {
    const camera = new THREE.PerspectiveCamera(fov, aspect, near, far);
    camera.position.set(...DEFAULT_CAMERA_POSITION);
    return camera;
  },

  /**
   * Scene without a background: the renderer is transparent, so the container's background (a design token, light or
   * dark mode) shows through. The old default was a 4.5 MB BMP skybox; a cube map stays available through
   * `ThreeJSScene.setBackground`.
   */
  createScene(): THREE.Scene {
    return new THREE.Scene();
  },

  /** Antialiased, transparent, low-power renderer (integrated GPU where available). */
  createRenderer(canvasElement: HTMLCanvasElement): THREE.WebGLRenderer {
    return new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      canvas: canvasElement,
      powerPreference: 'low-power',
    });
  },

  /** Ambient light so a model is visible without shadows. */
  createAmbientLight(color = 0xffffff, intensity = 5): THREE.AmbientLight {
    return new THREE.AmbientLight(color, intensity);
  },

  /**
   * Orbit controls: damping, zoom to cursor; distances are widened per model by the scene. Touch (#268): one finger
   * rotates, two fingers pinch-zoom and pan together; the pan moves in the plane of the screen.
   */
  createControls(camera: THREE.PerspectiveCamera, domElement: HTMLElement): OrbitControls {
    const controls = new OrbitControls(camera, domElement);
    controls.enabled = true;
    controls.minDistance = 2;
    controls.maxDistance = 10;
    controls.autoRotate = true;
    controls.enableZoom = true;
    controls.zoomToCursor = true;
    controls.target.set(...DEFAULT_TARGET);
    controls.autoRotateSpeed = 0;
    controls.enableDamping = true;
    controls.dampingFactor = 0.2;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    controls.update();
    return controls;
  },

  /**
   * Camera position and target that fit `box` into the frustum (FOV and aspect), keeping the current viewing
   * direction – or from `direction` (unit vector from the box towards the camera; the preset views, #268).
   * Sphere-based, so long or tall models are not clipped in any orientation. No animation here.
   */
  fitCameraToBox(
    camera: THREE.PerspectiveCamera,
    controls: Pick<OrbitControls, 'target'>,
    box: THREE.Box3,
    margin = 1.2,
    direction?: THREE.Vector3,
  ): { center: THREE.Vector3; targetPos: THREE.Vector3; radius: number } {
    const center = box.getCenter(new THREE.Vector3());
    const sphere = box.getBoundingSphere(new THREE.Sphere());

    const verticalFov = THREE.MathUtils.degToRad(camera.fov);
    const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * camera.aspect);
    const minHalfFov = Math.max(0.0001, Math.min(verticalFov, horizontalFov) / 2);

    const radius = Math.max(sphere.radius, 0.01);
    const distance = (radius / Math.sin(minHalfFov)) * margin;

    const view = direction ? direction.clone().normalize() : camera.position.clone().sub(controls.target).normalize();
    if (view.lengthSq() === 0) view.set(1, 0.5, 1).normalize();

    return { center, targetPos: center.clone().add(view.multiplyScalar(distance)), radius };
  },
};
