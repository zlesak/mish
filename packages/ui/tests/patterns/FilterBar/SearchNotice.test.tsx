// zlesak/mish#391, #409: the polite notice under a listing's filter bar that the search text was shortened (models,
// quizzes, quiz results, chapters). The live region is there before its text, so a screen reader announces the text.
import fs from 'node:fs';
import path from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SearchNotice } from '../../../src/patterns/FilterBar/SearchNotice';

describe('SearchNotice', () => {
  it('is an empty polite status region while there is nothing to say', () => {
    const { container } = render(<SearchNotice />);
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('');
    expect(region.getAttribute('aria-live')).not.toBe('assertive');
    expect(container.childElementCount).toBe(1);
  });

  it('says its message inside the same region that was there before, and empties it again', () => {
    const { rerender } = render(<SearchNotice message={undefined} />);
    const region = screen.getByRole('status');
    rerender(<SearchNotice message="Dotaz je příliš dlouhý." />);
    expect(screen.getByText('Dotaz je příliš dlouhý.').closest('[role="status"]')).toBe(region);
    rerender(<SearchNotice message={null} />);
    expect(region.isConnected).toBe(true);
    expect(region.textContent).toBe('');
  });
});

// jsdom has no layout: the rules are read from the stylesheet, comments stripped (a rule inside a selector list is read
// the way the browser reads it).
const css = fs
  .readFileSync(path.join(import.meta.dirname, '../../../src/patterns/FilterBar/SearchNotice.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
  selectors: selectors!.split(',').map((s) => s.trim()),
  declarations: Object.fromEntries(
    body!
      .split(';')
      .map((d) => d.split(':').map((x) => x.trim()))
      .filter((p): p is [string, string] => p.length >= 2 && p[0] !== ''),
  ),
}));

describe('SearchNotice styles (#391)', () => {
  it('only the empty region leaves the flow (no gap on the page); the notice itself stays in it', () => {
    for (const rule of rules.filter((r) => !r.selectors.includes('.notice:empty')))
      expect(rule.declarations, rule.selectors.join(',')).not.toHaveProperty('position');
    expect(rules.filter((r) => r.selectors.includes('.notice:empty'))).toEqual([
      { selectors: ['.notice:empty'], declarations: { position: 'absolute' } },
    ]);
  });
});
