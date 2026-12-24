import { describe, expect, it } from 'vitest';
import { foldSearch } from '../../src/react/foldSearch';

describe('the search of the viewer combobox', () => {
  it('ignores case and diacritics', () => {
    expect(foldSearch('Krček STEHENNÍ')).toBe('krcek stehenni');
  });

  it('ignores the invisible characters of a pasted text', () => {
    expect(foldSearch('\u2067Kr\u00ADč\u200Be\u200Ek\u2069')).toBe('krcek');
  });
});
