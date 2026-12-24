import { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import * as THREE from 'three';
import { AreaIdPass, MAX_PASS_PIXELS, visibleAreas } from '../scene/AreaIdPass';
import type { AreaIndexImage } from '../scene/areaIndex';

// #453: what the area-ID pass costs in a real browser – one draw of a 200 000-triangle sphere with three areas,
// the read back and the analysis – for canvases of 400 × 300, 1280 × 720 and 1920 × 1080, at full size and scaled down
// (MAX_PASS_PIXELS). Not a test (`skip-test`): scripts/area-id-bench.mjs opens it and prints the numbers it writes.

const SIZES = [
  [400, 300],
  [1280, 720],
  [1920, 1080],
] as const;
const RUNS = 12;

/** A 1024² area-index image: a cap, an equator ring and a split area (the bands of fixtures/sample_bands.png). */
function bandsIndex(): AreaIndexImage {
  const side = 1024;
  const data = new Uint8Array(side * side);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const u = (x + 0.5) / side;
      const v = (y + 0.5) / side;
      data[y * side + x] =
        v < 0.28 ? 1 : v >= 0.42 && v < 0.58 ? 2 : v >= 0.66 && v < 0.88 && (u < 0.2 || (u >= 0.55 && u < 0.7)) ? 3 : 0;
    }
  return { data, width: side, height: side, channels: 1, keys: ['cap', 'ring', 'split'] };
}

interface Row {
  canvas: string;
  image: string;
  median: number;
  max: number;
  draw: number;
  read: number;
  analyse: number;
  areas: number;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

async function bench(): Promise<{ renderer: string; rows: Row[] }> {
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.SphereGeometry(1, 500, 200), new THREE.MeshBasicMaterial()));
  const rows: Row[] = [];
  for (const [width, height] of SIZES)
    for (const maxPixels of [Infinity, MAX_PASS_PIXELS]) {
      const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 10);
      camera.position.set(-1.8, 0.6, 2.7);
      camera.lookAt(0, 0, 0);
      const pass = new AreaIdPass(renderer, { maxPixels });
      pass.setLayers([{ index: bandsIndex(), sampling: { flipY: false, wrapU: true, wrapV: true } }]);
      const totals: number[] = [];
      const parts = { draw: [] as number[], read: [] as number[], analyse: [] as number[] };
      let image = '';
      let areas = 0;
      // One warm-up run (shader compile, texture upload), then the measured ones.
      await pass.run(camera, root, { width, height });
      for (let i = 0; i < RUNS; i++) {
        const started = performance.now();
        const result = (await pass.run(camera, root, { width, height }))!;
        areas = visibleAreas(result).size;
        totals.push(performance.now() - started);
        parts.draw.push(result.timings.draw);
        parts.read.push(result.timings.read);
        parts.analyse.push(result.timings.analyse);
        image = `${result.width}×${result.height}`;
      }
      pass.dispose();
      rows.push({
        canvas: `${width}×${height}`,
        image,
        median: median(totals),
        max: Math.max(...totals),
        draw: median(parts.draw),
        read: median(parts.read),
        analyse: median(parts.analyse),
        areas,
      });
    }
  renderer.dispose();
  return { renderer: name, rows };
}

function Bench() {
  const [result, setResult] = useState<string>('');
  useEffect(() => {
    void bench().then(
      (value) => setResult(JSON.stringify(value)),
      (error: unknown) => setResult(JSON.stringify({ error: String(error) })),
    );
  }, []);
  return result ? <pre data-bench-result>{result}</pre> : null;
}

const meta = {
  title: 'Viewer/AreaIdPassCost',
  component: Bench,
  tags: ['skip-test', '!autodocs'],
} satisfies Meta<typeof Bench>;
export default meta;

export const Cost: StoryObj<typeof meta> = {};
