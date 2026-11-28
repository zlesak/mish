import { parse } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import { pseudoLocalize } from './pseudo.ts';

describe('pseudo-locale', () => {
  it('keeps arguments and plural syntax, changes and lengthens the text', () => {
    const source = 'Model používá {count, plural, one {# kapitola} few {# kapitoly} other {# kapitol}} – {name}';
    const pseudo = pseudoLocalize(source);
    expect(() => parse(pseudo)).not.toThrow();
    expect(pseudo).toContain('{name}');
    expect(pseudo).toMatch(/\{count,\s*plural,\s*one\s*\{# .+\}\s*few\s*\{# .+\}\s*other\s*\{# .+\}\}/);
    expect(pseudo.startsWith('⟦') && pseudo.endsWith('⟧')).toBe(true);
    expect(pseudoLocalize('Uložit kapitolu').length).toBeGreaterThanOrEqual(Math.ceil('Uložit kapitolu'.length * 1.3));
  });
});
