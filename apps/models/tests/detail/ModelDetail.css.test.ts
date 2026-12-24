import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: the wrapping of long names (#727) is checked in the stylesheet (comments stripped).
const css = fs
  .readFileSync(path.join(__dirname, '../../src/detail/ModelDetail.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of the rule with exactly this selector. */
const rule = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors!.split(',').some((s) => s.trim() === selector))
    .map(([, , body]) => body!)
    .join(';');

describe('the detail of a model on a phone', () => {
  it.each([
    ['.meta', 'the author'],
    ['.text', 'the description'],
    ['.usage', 'the chapters and quizzes that use the model'],
  ])('#727: %s wraps a long word (%s)', (selector) => {
    expect(rule(selector)).toContain('overflow-wrap: anywhere');
  });
});
