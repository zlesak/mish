import { describe, expect, it } from 'vitest';
import { normalizeText } from '../../src/internal/normalize';

describe('normalizeText (the combo box of the filter bar)', () => {
  it('drops the invisible characters of pasted text, as the server search does (#733)', () => {
    expect(normalizeText('Srde\u00ADč\u200Bn\u200C\u200D\u2060í\uFEFF komora')).toBe('srdecni komora');
  });

  it('drops direction marks, embeddings, isolates, invisible operators and the grapheme joiner', () => {
    expect(normalizeText('\u202BSr\u034Fde\u200Eč\u200Fn\u2064í\u202C \u2066komora\u2069')).toBe('srdecni komora');
  });

  it('folds the final sigma as the server does, so a part of a longer word is found', () => {
    expect(normalizeText('ΟΔΟΣΤΡΩΜΑ')).toContain(normalizeText('ΟΔΟΣ'));
    expect(normalizeText('ΟΔΟΣ')).toBe('οδοσ');
  });
});
