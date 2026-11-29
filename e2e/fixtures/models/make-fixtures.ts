// Generates the small model fixtures of the e2e suite (M2-7): a textured sphere as OBJ with texture coordinates, its
// main texture (a colour gradient with a grid, so a drawn model has many colours, lib/scene.ts), an other texture
// with three flat colour areas and the areas CSV that names them (FILE-010, paired by name, FILE-012). A few tens of kB
// in all: the old system's femur (14 MB) stays out of the PR suite (PLAN-M2 §5). Run with
// `node e2e/fixtures/models/make-fixtures.ts` (needs Playwright's Chromium for the JPEG encoder) and commit the files.
// EICAR is never a file here: specs build it at run time (lib/models.ts).
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const dir = import.meta.dirname;
const SEGMENTS = 24;
const RINGS = 12;

const v: string[] = [];
const vt: string[] = [];
const f: string[] = [];
for (let r = 0; r <= RINGS; r++) {
  const phi = (r / RINGS) * Math.PI;
  for (let s = 0; s <= SEGMENTS; s++) {
    const theta = (s / SEGMENTS) * 2 * Math.PI;
    v.push(
      `v ${(-Math.cos(theta) * Math.sin(phi)).toFixed(5)} ${Math.cos(phi).toFixed(5)} ${(Math.sin(theta) * Math.sin(phi)).toFixed(5)}`,
    );
    vt.push(`vt ${(s / SEGMENTS).toFixed(5)} ${(1 - r / RINGS).toFixed(5)}`);
  }
}
for (let r = 0; r < RINGS; r++)
  for (let s = 0; s < SEGMENTS; s++) {
    const a = r * (SEGMENTS + 1) + s + 1;
    const b = a + SEGMENTS + 1;
    f.push(`f ${a}/${a} ${b}/${b} ${a + 1}/${a + 1}`, `f ${b}/${b} ${b + 1}/${b + 1} ${a + 1}/${a + 1}`);
  }
writeFileSync(
  path.join(dir, 'koule.obj'),
  ['# e2e fixture: UV sphere (M2-7)', 'o koule', ...v, ...vt, ...f, ''].join('\n'),
);

writeFileSync(
  path.join(dir, 'koule-oblasti.csv'),
  ['#ff0000;Severní pól', '#00ff00;Rovník', '#0000ff;Jižní pól', ''].join('\n'),
);

const browser = await chromium.launch();
const page = await browser.newPage();
const jpeg = async (draw: string) =>
  Buffer.from(
    await page.evaluate(async (code) => {
      const canvas = new OffscreenCanvas(128, 128);
      const ctx = canvas.getContext('2d')!;
      new Function('ctx', code)(ctx);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
      return [...new Uint8Array(await blob.arrayBuffer())];
    }, draw),
  );
writeFileSync(
  path.join(dir, 'koule.jpg'),
  await jpeg(`
    for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
      ctx.fillStyle = 'rgb(' + x * 2 + ',' + y * 2 + ',' + (255 - x - y) + ')';
      ctx.fillRect(x, y, 1, 1);
    }
    ctx.strokeStyle = '#ffffff';
    for (let i = 0; i <= 128; i += 16) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 128); ctx.moveTo(0, i); ctx.lineTo(128, i); ctx.stroke(); }
  `),
);
writeFileSync(
  path.join(dir, 'koule-oblasti.jpg'),
  await jpeg(`
    ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 128, 43);
    ctx.fillStyle = '#00ff00'; ctx.fillRect(0, 43, 128, 42);
    ctx.fillStyle = '#0000ff'; ctx.fillRect(0, 85, 128, 43);
  `),
);
await browser.close();
console.log('fixtures written to', dir);
