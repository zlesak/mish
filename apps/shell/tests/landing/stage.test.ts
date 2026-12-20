// #295: every file of the landing stage exists in the release (apps/shell/public), like the showcase videos (videos.test.ts).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { heroStage, POSTER_SIZE, stageFiles, type HeroStageModel } from '../../src/landing/stage';

const publicDir = path.resolve(import.meta.dirname, '../../public');
const missing = (stage: HeroStageModel | undefined) =>
  stageFiles(stage).filter((file) => !existsSync(path.join(publicDir, file)));

describe('landing stage registry', () => {
  it('every referenced model, texture and poster file exists in apps/shell/public', () => {
    expect(missing(heroStage)).toEqual([]);
  });

  it('mutant: files that were never committed are caught (all named)', () => {
    const ghost: HeroStageModel = {
      model: '/landing/stage/ghost.glb',
      texture: '/landing/stage/ghost.png',
      poster: '/landing/stage/ghost-poster.webp',
      view: { tiltDegrees: 0, distanceScale: 1 },
      secondsPerTurn: 40,
      labels: [],
    };
    expect(missing(ghost)).toEqual([
      '/landing/stage/ghost.glb',
      '/landing/stage/ghost.png',
      '/landing/stage/ghost-poster.webp',
    ]);
  });

  it('without a model there is nothing to check (the drawing stays)', () => {
    expect(stageFiles(undefined)).toEqual([]);
  });

  it('two or three labels, each with a unit-length normal and a poster point inside the poster', () => {
    const labels = heroStage?.labels ?? [];
    expect(labels.length).toBeGreaterThanOrEqual(2);
    expect(labels.length).toBeLessThanOrEqual(3);
    for (const { normal, poster, id } of labels) {
      expect(Math.hypot(...normal), id).toBeCloseTo(1, 2);
      expect(poster.x, id).toBeGreaterThan(0);
      expect(poster.x, id).toBeLessThan(POSTER_SIZE.width);
      expect(poster.y, id).toBeGreaterThan(0);
      expect(poster.y, id).toBeLessThan(POSTER_SIZE.height);
    }
  });
});
