// Writes the model of the landing page's stage (#295) into apps/shell/public/landing/stage/: the seed's torus
// "Anuloid (ukázka)" (data.ts, synthetic.ts) as OBJ with its main texture, so the stage shows the same generated
// model as the seed, without the API (a visitor cannot read models). Deterministic: the same bytes every run.
// Regenerate with `node scripts/seed/make-landing-stage.ts` (Node 24) from the repository root, then commit the files.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SEED_MODELS } from './data.ts';

const seed = SEED_MODELS.find((model) => model.key === 'anuloid');
if (!seed) throw new Error('the seed has no model "anuloid"');
const out = path.resolve(import.meta.dirname, '../../apps/shell/public/landing/stage');
mkdirSync(out, { recursive: true });
for (const file of [seed.obj, seed.mainTexture]) writeFileSync(path.join(out, file.name), file.bytes);
console.log(
  `landing stage: ${seed.obj.name} (${seed.obj.bytes.length} B), ${seed.mainTexture.name} (${seed.mainTexture.bytes.length} B) -> ${out}`,
);
