import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(import.meta.dirname, '../../src/list/QuizList.module.css'), 'utf8');

describe('the room of the last result', () => {
  it('is never wider than a phone row, however large the text is', () => {
    const phone = css.slice(css.indexOf('@media screen and (width < 48rem)'));
    expect(phone).toMatch(/span\.lastResult \{[^}]*min-inline-size: min\(10rem, 100%\);/);
  });

  it('lets a long result wrap instead of running out of its card', () => {
    expect(css).toMatch(/span\.lastResult > span \{\s*white-space: normal;/);
  });
});
