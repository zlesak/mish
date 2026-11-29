// @vitest-environment jsdom
// Mutant (M2-2 Done): with `href` kept without the scheme check, the XSS corpus must fail. The sanitizer runs with
// safeHref replaced by "keep any value"; the oracle (test/safe-html.ts, jsdom) must then find dangerous URLs.
// The second mutant of the Done list (a kept `style` attribute) is a source edit, recorded in the M2-2 report.
import { describe, expect, it, vi } from 'vitest';
import { XSS_CORPUS } from '../test/xss-corpus.js';
import { unsafePartsOfHtml } from '../test/safe-html.js';

vi.mock('./url.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./url.js')>()),
  safeHref: (value: string) => value,
}));

describe('mutant: href without the scheme check', () => {
  it('the corpus catches it', async () => {
    const { sanitizeInline } = await import('./inline.js');
    const failing = XSS_CORPUS.filter((s) => unsafePartsOfHtml(sanitizeInline(s.html)).length > 0).map((s) => s.name);
    expect(failing).toEqual(
      expect.arrayContaining(['javascript href', 'javascript href decimal entities', 'data html href']),
    );
    expect(failing.length).toBeGreaterThanOrEqual(10);
  });
});
