// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const css = fs.readFileSync(path.join(__dirname, '../../../src/patterns/CheckPanel/CheckPanel.module.css'), 'utf8');

it('the bullet of a sentence that wraps stands beside its first line', () => {
  expect(css).toMatch(/\.findings \.textButton \{[^}]*vertical-align: top;/);
});
