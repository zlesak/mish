// #295: the landing page's stage is dark navy in both modes (product decision): its tokens have no dark value, and the
// text and chips on it keep 4.5:1.
import { describe, expect, it } from 'vitest';
import { checkPairs, loadPairs } from '../scripts/contrast.mjs';
import { tokenValues } from '../generated/tokens.ts';

const STAGE = [
  'color-stage',
  'color-stage-strong',
  'color-on-stage',
  'color-stage-accent',
  'color-stage-muted',
  'color-stage-accent-strong',
] as const;

describe('stage tokens (#295)', () => {
  it.each(STAGE)('%s is the same in light and dark', (name) => {
    expect(tokenValues.light[name]).toBeTruthy();
    expect(tokenValues.dark[name]).toBe(tokenValues.light[name]);
  });

  it('the stage is dark: white text on it and on the chips reaches 4.5:1 in both modes', () => {
    const results = checkPairs(tokenValues, loadPairs()).filter((r) => r.fg === 'on-stage');
    expect(results.map((r) => `${r.mode} ${r.bg}`).sort()).toEqual([
      'dark stage',
      'dark stage-accent',
      'dark stage-accent-strong',
      'dark stage-strong',
      'light stage',
      'light stage-accent',
      'light stage-accent-strong',
      'light stage-strong',
    ]);
    for (const r of results) expect(r.ratio, `${r.mode} ${r.bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it('#659: secondary text on the stage and on its chips reaches 4.5:1 in both modes', () => {
    const results = checkPairs(tokenValues, loadPairs()).filter((r) => r.fg === 'stage-muted');
    expect(results).toHaveLength(4);
    for (const r of results) expect(r.ratio, `${r.mode} ${r.bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it('#659: the picture of a model lies on a surface of the mode', () => {
    for (const mode of ['light', 'dark'] as const)
      expect(tokenValues[mode]['color-model-image-bg']).toBe(tokenValues[mode]['color-surface-sunken']);
  });

  it('#659: the header size is one target and its padding', () => {
    const px = (value: string) => Number(value.replace(/px$/, ''));
    const { light } = tokenValues;
    expect(px(light['size-header'])).toBe(px(light['size-target-min']) + 2 * px(light['space-2']));
  });
});
