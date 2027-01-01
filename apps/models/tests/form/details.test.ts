import { describe, expect, it } from 'vitest';
import type { Model } from '@mish/api-client/models';
import { detailsOf, holdsDetails, originValues } from '../../src/form/details';

const origin = { author: 'Jan Novák', source: null, license: 'CC0 1.0' };
const stored = { name: 'Femur', studentDescription: null, origin } as Model;
const sent = detailsOf({ name: 'Femur', description: '', orientation: null, origin: originValues(origin) }, stored);

describe('whether the stored model holds what a save sent (MOD-052)', () => {
  it('compares the origin', () => {
    expect(holdsDetails(stored, sent)).toBe(true);
    expect(holdsDetails({ ...stored, origin: { ...origin, license: 'CC BY 4.0' } }, sent)).toBe(false);
    expect(holdsDetails({ ...stored, origin: null }, sent)).toBe(false);
  });
});
