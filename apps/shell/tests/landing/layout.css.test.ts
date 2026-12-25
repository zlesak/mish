import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WIDE } from '../../src/landing/useStory';

// jsdom has no layout: the two layouts of the page and its headline are in the stylesheets (#854).
describe('the layouts of the landing page', () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, '../../src/landing', file), 'utf8');
  const sheets = ['Interactive.module.css', 'StageView.module.css', 'snap.css'];

  it('change at 48rem in the script and the stylesheets alike', () => {
    expect(WIDE).toBe('(min-width: 48rem)');
    for (const file of ['Interactive.module.css', 'StageView.module.css']) {
      expect(read(file), file).toContain('@media (width >= 48rem) {');
    }
    // 64rem only limits the sizes for a tablet and a small window; it starts no layout of a phone.
    for (const file of sheets) expect(read(file), file).not.toMatch(/width < 64rem\) and \(height/);
  });

  it('breaks the headline between words only', () => {
    expect(read('Interactive.module.css')).not.toMatch(/hyphens:\s*auto/);
  });
});
