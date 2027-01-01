// The form's first load has no room for React Aria's popover and listbox (@mish/ui/select, menu: 50 kB of the shared
// row of nfr.md). Statically: no file of the remote imports them; e2e/specs/budgets.spec.ts is the measured check.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '../../src');
const HEAVY = /^\s*(?:import|export)\s(?!type\s)[^;]*?from\s+['"]@mish\/ui\/(?:select|menu)['"]/m;

describe('the models remote keeps the listbox stack out of its first loads', () => {
  it('no static import of @mish/ui/select or /menu', () => {
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(20);
    expect(files.filter((f) => HEAVY.test(readFileSync(path.join(src, f), 'utf8')))).toEqual([]);
    expect(HEAVY.test("import { Select } from '@mish/ui/select';")).toBe(true);
  });
});
