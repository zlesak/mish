// Writes the model of the landing page's stage (#295, #853) into apps/shell/public/landing/stage/: the schematic femur
// of landing-femur.ts with its surface and areas textures, and into apps/shell/src/landing/femur.json the names of the
// files and of the areas with the places of their labels. Deterministic: the same bytes every run.
// Regenerate with `node scripts/seed/make-landing-stage.ts` (Node 24) from the repository root, then commit the files,
// and take the posters again (e2e/scripts/capture-stage-poster.ts).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildFemur } from './landing-femur.ts';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.join(root, 'apps/shell/public/landing/stage');
mkdirSync(out, { recursive: true });
const femur = buildFemur();
const files = {
  model: ['femur.glb', femur.model],
  texture: ['femur.png', femur.texture],
  areasTexture: ['femur-areas.png', femur.areasTexture],
} as const;
for (const [name, bytes] of Object.values(files)) writeFileSync(path.join(out, name), bytes);
const manifest = {
  model: files.model[0],
  texture: files.texture[0],
  areasTexture: files.areasTexture[0],
  areas: femur.areas,
};
writeFileSync(path.join(root, 'apps/shell/src/landing/femur.json'), `${JSON.stringify(manifest)}\n`);
for (const [name, bytes] of Object.values(files)) console.log(`${name}: ${bytes.length} B`);
console.log(`${femur.mesh.positions.length} vertices, ${femur.mesh.triangles.length} triangles`);
for (const { name } of femur.areas) {
  const label = femur.areas.findIndex((a) => a.name === name);
  console.log(`  ${name}: ${femur.labels.filter((l) => l === label).length}`);
}
