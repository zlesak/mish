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
    ['.person', 'the author', 'break-word'],
    ['.text', 'the description', 'break-word'],
    ['.usage a', 'the chapters and quizzes that use the model', 'break-word'],
  ])('#727: %s wraps a long word (%s)', (selector, _, wrap) => {
    expect(rule(selector)).toContain(`overflow-wrap: ${wrap}`);
  });

  it('#727: a row or a list with badges and headings breaks no word', () => {
    expect(rule('.meta')).not.toContain('overflow-wrap');
    expect(rule('.usage')).not.toContain('overflow-wrap');
  });
});
