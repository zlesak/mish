import { describe, expect, it } from 'vitest';
import { p75, vitalsProblems } from './vitals';

describe('p75 (nearest rank)', () => {
  it('is the value at rank ceil(0.75 n) of the sorted samples', () => {
    expect(p75([4, 1, 3, 2])).toBe(3);
    expect(p75([10])).toBe(10);
    expect(p75([5, 1, 2])).toBe(5);
  });
  it('refuses no samples', () => {
    expect(() => p75([])).toThrow();
  });
});

describe('vitalsProblems (nfr.md: LCP < 2.5 s, CLS <= 0.1 at p75)', () => {
  it('passes a route with one slow outlier out of four', () => {
    expect(
      vitalsProblems('/', [
        { lcp: 900, cls: 0 },
        { lcp: 1000, cls: 0 },
        { lcp: 1100, cls: 0.01 },
        { lcp: 4000, cls: 0 },
      ]),
    ).toEqual([]);
  });
  it('fails LCP at 2500 ms and CLS over 0.1', () => {
    const slow = Array.from({ length: 4 }, () => ({ lcp: 2500, cls: 0.11 }));
    expect(vitalsProblems('/models', slow)).toEqual([
      '/models: LCP p75 2500 ms >= 2500 ms',
      '/models: CLS p75 0.110 > 0.1',
    ]);
  });
  it('fails a route without any LCP entry (nothing painted)', () => {
    expect(vitalsProblems('/', [{ lcp: null, cls: 0 }])).toEqual([
      '/: no largest-contentful-paint entry in 1 of 1 loads',
    ]);
  });
});
