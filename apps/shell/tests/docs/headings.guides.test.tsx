// @vitest-environment jsdom
// Every guide as its page draws it: under the title (h1) the headings follow each other, no level is skipped (#882).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ContentView } from '@mish/content/react';
import { headingBlocks, type DocsGuide } from '../../src/docs/guide';

afterEach(cleanup);

const dirs = ['../../public/docs', '../../../api/guides'].map((dir) => path.resolve(import.meta.dirname, dir));
const guides = dirs.flatMap((dir) =>
  readdirSync(dir)
    .filter((file) => file.endsWith('.json') && file !== 'index.json')
    .map((file) => [file, JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as DocsGuide] as const),
);

describe('headings of the guides (#882)', () => {
  it.each(guides)('DOC-010: %s: no level is skipped under the title', (_file, guide) => {
    const { container } = render(<ContentView content={{ blocks: headingBlocks(guide.blocks) }} />);
    const headings = [...container.querySelectorAll('h1, h2, h3, h4, h5, h6')];
    expect(headings).toHaveLength(guide.blocks.filter((block) => block.type === 'header').length);
    let previous = 1; // the title of the page
    for (const heading of headings) {
      const level = Number(heading.tagName.slice(1));
      expect(level, heading.textContent ?? '').toBeGreaterThan(1);
      expect(level, heading.textContent ?? '').toBeLessThanOrEqual(previous + 1);
      previous = level;
    }
  });
});
