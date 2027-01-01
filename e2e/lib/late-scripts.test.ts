import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ERROR_CARD_CHUNK, lateScripts } from './late-scripts';

const card = `/static/js/async/${ERROR_CARD_CHUNK}.1057376e.js`;

describe('lateScripts', () => {
  it('lets the planned fetch of the error card through', () => {
    expect(lateScripts(['/static/js/index.89bd13aa.js', card], 1)).toEqual([]);
  });

  it('names every other script that came after the page had settled', () => {
    const others = [
      '/static/js/async/ud.1057376e.js',
      `/static/js/async/${ERROR_CARD_CHUNK}-x.1057376e.js`,
      `/remotes/quizzes/static/js/async/${ERROR_CARD_CHUNK}.1057376e.js`,
    ];
    expect(lateScripts(['/static/js/index.89bd13aa.js', card, ...others], 1)).toEqual(others);
  });

  it('looks only at what came after', () => {
    expect(lateScripts(['/static/js/async/ud.1057376e.js'], 1)).toEqual([]);
  });

  it('knows the name the shell builds the card under', () => {
    const entry = readFileSync(path.resolve(import.meta.dirname, '../../packages/ui/src/entries/page.ts'), 'utf8');
    expect(entry).toContain(`webpackChunkName: '${ERROR_CARD_CHUNK}'`);
  });
});
