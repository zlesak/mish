// #853: from the camera of a quiz question every one of its letters is on a part of the model the camera sees. Checked
// on the shipped model, with the places the viewer picks (StageViewer `facingSpot`: the one facing the camera most).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cameraPosition, poseFor, type Vec3 } from '../../../../packages/3d-viewer/src/scene/stagePose';
import { QUIZ } from '../../src/landing/anatomy';
import { schematic, type StageLayout } from '../../src/landing/stage';
import { STORY_START, storyShot } from '../../src/landing/story';

/** The vertical field of view of the viewer's camera (SceneSetup). */
const FOV = 45;

const bytes = readFileSync(path.resolve(import.meta.dirname, '../../public/landing/stage/femur.glb'));
const jsonLength = bytes.readUInt32LE(12);
const gltf = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString()) as {
  accessors: { count: number; min: Vec3; max: Vec3 }[];
  bufferViews: { byteOffset: number }[];
};
const data = bytes.subarray(28 + jsonLength);
const [positionsAt, , , indicesAt] = gltf.bufferViews.map((view) => view.byteOffset) as number[];
const positions = Array.from({ length: gltf.accessors[0]!.count }, (_, v) =>
  [0, 4, 8].map((o) => data.readFloatLE(positionsAt! + v * 12 + o)),
);
const triangles = Array.from({ length: gltf.accessors[3]!.count / 3 }, (_, t) =>
  [0, 2, 4].map((o) => positions[data.readUInt16LE(indicesAt! + t * 6 + o)]!),
);

const sub = (a: readonly number[], b: readonly number[]) => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: readonly number[], b: readonly number[]) => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];

/** Whether the model stands between the camera and the point (the point's own surface does not count). */
function hidden(camera: readonly number[], point: readonly number[]): boolean {
  const ray = sub(point, camera);
  return triangles.some(([a, b, c]) => {
    const [u, v] = [sub(b!, a!), sub(c!, a!)];
    const p = cross(ray, v);
    const det = dot(u, p);
    if (Math.abs(det) < 1e-12) return false;
    const s = sub(camera, a!);
    const i = dot(s, p) / det;
    const q = cross(s, u);
    const j = dot(ray, q) / det;
    const along = dot(v, q) / det;
    return i >= 0 && j >= 0 && i + j <= 1 && along > 0 && along < 0.98;
  });
}

describe.each(['wide', 'narrow'] as const satisfies readonly StageLayout[])('the quiz, %s layout', (layout) => {
  it.each(QUIZ.map((question, index) => [question.ask, index] as const))(
    'shows every letter of the question about %s',
    (_, index) => {
      const state = { ...STORY_START, scene: 'quiz' as const, quiz: { index, answer: null, score: 0 } };
      const shot = storyShot(state, layout, schematic.views!);
      const camera = cameraPosition(poseFor(shot, gltf.accessors[0]!, FOV));
      for (const option of QUIZ[index]!.options) {
        const spots = schematic.areas.list.find((area) => area.key === option)!.spots!;
        const [best] = spots
          .map(({ point, normal }) => {
            const to = sub(camera, point);
            return { point, facing: dot(to, normal) / Math.hypot(...to) };
          })
          .sort((a, b) => b.facing - a.facing);
        // Well towards the camera, not on the rim of the silhouette.
        expect(best!.facing, option).toBeGreaterThan(0.35);
        expect(hidden(camera, best!.point), option).toBe(false);
      }
    },
  );
});
