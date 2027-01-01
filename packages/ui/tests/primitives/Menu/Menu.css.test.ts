import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(path.resolve(import.meta.dirname, '../../../src/primitives/Menu/Menu.module.css'), 'utf8');

describe('the list of a menu', () => {
  it('#994: is never wider than the window, also where 12rem is (a narrow phone with large text)', () => {
    const popover = /\.popover \{([^}]*)\}/.exec(css)![1]!;
    expect(popover).toMatch(/min-inline-size: min\(12rem, 100vw[^;]*\);/);
    expect(popover).toMatch(/max-inline-size: calc\(100vw[^;]*\);/);
  });
});
