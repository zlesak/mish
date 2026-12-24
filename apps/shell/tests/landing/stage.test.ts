// #295, #611: every file of the stand-in stage exists in the release (apps/shell/public); the scan's files come from
// the build setting, and without it nothing of a scan is referred to.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCAN_PATH, stageSource, stageSourceFor, type ScanManifest } from '../../src/landing/scan';
import { NEUTRAL_VIEWS, STAND_IN_LABELS, standIn, stageFiles, type StageSource } from '../../src/landing/stage';

const publicDir = path.resolve(import.meta.dirname, '../../public');
const missing = (stage: StageSource) => stageFiles(stage).filter((file) => !existsSync(path.join(publicDir, file)));

const manifest: ScanManifest = {
  model: 'model.glb',
  texture: 'surface.webp',
  areasTexture: 'areas.webp',
  areas: [{ name: 'caput femoris', color: '#123456' }],
};

describe('landing stage files', () => {
  it('every file of the stand-in exists in apps/shell/public', () => {
    expect(missing(standIn)).toEqual([]);
  });

  it('a file that was never committed is caught', () => {
    const ghost: StageSource = { scan: false, model: { url: '/landing/stage/ghost.glb', textureUrl: '/x.png' } };
    expect(missing(ghost)).toEqual(['/landing/stage/ghost.glb', '/x.png']);
  });

  it('without the scan setting the stage is the stand-in: no model of a scan, no areas', () => {
    expect(stageSource).toBe(standIn);
    expect(stageSourceFor(null).areas).toBeUndefined();
    expect(JSON.stringify(standIn)).not.toContain(SCAN_PATH);
  });

  it('with the setting every file comes from the scan folder and the areas carry their names', () => {
    const source = stageSourceFor(manifest);
    expect(source.scan).toBe(true);
    expect([source.model.url, source.model.textureUrl, source.areas?.textureUrl]).toEqual([
      '/landing/scan/model.glb',
      '/landing/scan/surface.webp',
      '/landing/scan/areas.webp',
    ]);
    expect(source.areas?.list).toEqual([{ key: 'caput femoris', color: '#123456' }]);
    expect(source.posters).toBeUndefined();
  });

  it('the views of the camera come from the manifest; what it leaves out is neutral', () => {
    expect(stageSourceFor(manifest).views).toEqual(NEUTRAL_VIEWS);
    const views = stageSourceFor({ ...manifest, views: { list: [1, 0, 0] } }).views;
    expect(views).toEqual({ ...NEUTRAL_VIEWS, list: [1, 0, 0] });
  });

  it('the stand-in labels have unit normals', () => {
    for (const { normal, id } of STAND_IN_LABELS) expect(Math.hypot(...normal), id).toBeCloseTo(1, 2);
  });
});
