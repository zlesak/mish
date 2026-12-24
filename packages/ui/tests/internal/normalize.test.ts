import { describe, expect, it } from 'vitest';
import { normalizeText } from '../../src/internal/normalize';

describe('normalizeText (the combo box of the filter bar)', () => {
  it('drops the invisible characters of pasted text, as the server search does (#733)', () => {
    expect(normalizeText('Srde\u00ADč\u200Bn\u200C\u200D\u2060í\uFEFF komora')).toBe('srdecni komora');
  });
});
