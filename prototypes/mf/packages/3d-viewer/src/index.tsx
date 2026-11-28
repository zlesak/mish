import { useEffect, useRef, useState } from 'react';
import {
  AmbientLight,
  Box3,
  Color,
  DirectionalLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  REVISION,
  Scene,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import styles from './viewer.module.css';

/** Exposed so the prototype can prove which copy of three a remote got. */
export const THREE_REVISION = REVISION;

export type ModelSource =
  | { format: 'glb'; url: string }
  | { format: 'obj'; url: string; textureUrl: string };

export interface RenderedInfo {
  url: string;
  /** ms since navigation start (performance.now()) when the first frame with the textured model was drawn */
  at: number;
  /** share of sampled pixels that differ from the clear colour: > 0 means the model is really on screen */
  coverage: number;
}

export interface ModelViewerProps {
  source: ModelSource;
  /** accessible name of the scene (role="img") */
  label: string;
  caption?: string;
  loadingText?: string;
  errorText?: string;
  onRendered?: (info: RenderedInfo) => void;
}

const CLEAR = new Color('#eef1f5');

async function loadObject(source: ModelSource): Promise<Object3D> {
  if (source.format === 'glb') {
    // GLTFLoader resolves only after embedded textures are decoded, so the first frame is textured.
    const gltf = await new GLTFLoader().loadAsync(source.url);
    return gltf.scene;
  }
  const [obj, texture] = await Promise.all([
    new OBJLoader().loadAsync(source.url),
    new TextureLoader().loadAsync(source.textureUrl),
  ]);
  texture.colorSpace = SRGBColorSpace;
  const material = new MeshStandardMaterial({ map: texture });
  obj.traverse((child) => {
    if (child instanceof Mesh) child.material = material;
  });
  return obj;
}

/** Share of pixels in a 32x32 grid over the canvas that are not the clear colour (read right after render). */
function sampleCoverage(renderer: WebGLRenderer): number {
  const gl = renderer.getContext();
  const w = gl.drawingBufferWidth;
  const h = gl.drawingBufferHeight;
  const px = new Uint8Array(4);
  const bg = [CLEAR.r, CLEAR.g, CLEAR.b].map((c) => Math.round(c * 255));
  let hit = 0;
  const n = 32;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      gl.readPixels(Math.floor(((i + 0.5) * w) / n), Math.floor(((j + 0.5) * h) / n), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      if (Math.abs(px[0] - bg[0]) + Math.abs(px[1] - bg[1]) + Math.abs(px[2] - bg[2]) > 12) hit++;
    }
  }
  return hit / (n * n);
}

export function ModelViewer({ source, label, caption, loadingText = 'Načítám model…', errorText = 'Model se nepodařilo načíst.', onRendered }: ModelViewerProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let disposed = false;
    setStatus('loading');

    const renderer = new WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(CLEAR);
    renderer.outputColorSpace = SRGBColorSpace;
    const scene = new Scene();
    const camera = new PerspectiveCamera(45, 1, 0.01, 1000);
    scene.add(new AmbientLight(0xffffff, 1.2));
    const sun = new DirectionalLight(0xffffff, 1.5);
    sun.position.set(3, 5, 4);
    scene.add(sun);
    const controls = new OrbitControls(camera, renderer.domElement);
    const render = () => renderer.render(scene, camera);
    controls.addEventListener('change', render);

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = stage;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    };
    renderer.domElement.setAttribute('role', 'img');
    renderer.domElement.setAttribute('aria-label', label);
    stage.prepend(renderer.domElement);
    const ro = new ResizeObserver(resize);
    ro.observe(stage);
    resize();

    loadObject(source)
      .then((object) => {
        if (disposed) return;
        const box = new Box3().setFromObject(object);
        const size = box.getSize(new Vector3()).length() || 1;
        const center = box.getCenter(new Vector3());
        object.position.sub(center);
        scene.add(object);
        camera.near = size / 100;
        camera.far = size * 100;
        camera.position.set(0, size * 0.2, size * 1.1);
        camera.lookAt(0, 0, 0);
        camera.updateProjectionMatrix();
        controls.update();
        render();
        const coverage = sampleCoverage(renderer);
        const at = performance.now();
        performance.mark('mish:model-rendered', { detail: { url: source.url, coverage } });
        setStatus('ready');
        onRenderedRef.current?.({ url: source.url, at, coverage });
      })
      .catch((err) => {
        if (disposed) return;
        console.error('[3d-viewer]', err);
        setStatus('error');
      });

    return () => {
      disposed = true;
      ro.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        if (o instanceof Mesh) {
          o.geometry.dispose();
          const m = o.material as MeshStandardMaterial;
          m.map?.dispose();
          m.dispose();
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [source.url, source.format === 'obj' ? source.textureUrl : '']);

  return (
    <figure className={styles.figure}>
      <div ref={stageRef} className={styles.stage} aria-busy={status === 'loading'}>
        {status !== 'ready' && (
          <p className={styles.status} role="status">
            {status === 'loading' ? loadingText : errorText}
          </p>
        )}
      </div>
      {caption && <figcaption className={styles.caption}>{caption}</figcaption>}
    </figure>
  );
}

export default ModelViewer;
