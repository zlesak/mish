// #295, #611, #853: every file of the schematic femur's stage exists in the release (apps/shell/public); the scan's files
// come from the build setting, and without it nothing of a scan is referred to.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAPTER_TERMS, QUIZ } from '../../src/landing/anatomy';
import { SCAN_PATH, stageSource, stageSourceFor, type ScanManifest } from '../../src/landing/scan';
import { NEUTRAL_VIEWS, schematic, stageFiles, type StageSource } from '../../src/landing/stage';

const publicDir = path.resolve(import.meta.dirname, '../../public');
const missing = (stage: StageSource) => stageFiles(stage).filter((file) => !existsSync(path.join(publicDir, file)));

const manifest: ScanManifest = {
  model: 'model.glb',
  texture: 'surface.webp',
  areasTexture: 'areas.webp',
  areas: [{ name: 'caput femoris', color: '#123456' }],
};

describe('landing stage files', () => {
  it('every file of the schematic femur exists in apps/shell/public', () => {
    expect(missing(schematic)).toEqual([]);
  });

  it('a file that was never committed is caught', () => {
    const ghost: StageSource = {
      ...schematic,
      posters: undefined,
      model: { url: '/landing/stage/ghost.glb', textureUrl: '/x.png' },
      areas: { textureUrl: '/y.png', list: [] },
    };
    expect(missing(ghost)).toEqual(['/landing/stage/ghost.glb', '/x.png', '/y.png']);
  });

  it('without the scan setting the stage is the schematic femur, which is not said to be a scan', () => {
    expect(stageSource).toBe(schematic);
    expect(schematic.scan).toBe(false);
    expect(JSON.stringify(schematic)).not.toContain(SCAN_PATH);
  });

  it('the schematic femur has every structure the chapter and the quiz name, with places for its label', () => {
    const named = [
      ...CHAPTER_TERMS.flatMap((terms) => Object.values<string>(terms)),
      ...QUIZ.flatMap((q) => q.options),
    ];
    expect(schematic.areas.list.map((area) => area.key)).toEqual(expect.arrayContaining(named));
    for (const { key, spots } of schematic.areas.list) {
      expect(spots?.length, key).toBeGreaterThan(0);
      for (const { normal } of spots!) expect(Math.hypot(...normal), key).toBeCloseTo(1, 2);
    }
    expect(Object.keys(schematic.views!.questions)).toEqual(QUIZ.map((question) => question.ask));
  });

  it('with the setting every file comes from the scan folder and the areas carry their names', () => {
    const source = stageSourceFor(manifest);
    expect(source.scan).toBe(true);
    expect([source.model.url, source.model.textureUrl, source.areas.textureUrl]).toEqual([
      '/landing/scan/model.glb',
      '/landing/scan/surface.webp',
      '/landing/scan/areas.webp',
    ]);
    expect(source.areas.list).toEqual([{ key: 'caput femoris', color: '#123456' }]);
    expect(source.posters).toBeUndefined();
  });

  it('the views of the camera come from the manifest; what it leaves out is neutral', () => {
    expect(stageSourceFor(manifest).views).toEqual(NEUTRAL_VIEWS);
    const views = stageSourceFor({ ...manifest, views: { list: [1, 0, 0] } }).views;
    expect(views).toEqual({ ...NEUTRAL_VIEWS, list: [1, 0, 0] });
  });
});
