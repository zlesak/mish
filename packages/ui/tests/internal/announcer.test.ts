import { afterEach, describe, expect, it, vi } from 'vitest';

import { dropDanglingAnnouncements } from '../../src/internal/announcer';

describe('dropDanglingAnnouncements', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('drops an announcement whose referenced name is gone, now and after the delay', () => {
    vi.useFakeTimers();
    document.body.innerHTML =
      '<div data-live-announcer><div role="log"><div id="a1" role="img" aria-labelledby="gone"></div></div></div>';
    dropDanglingAnnouncements();
    expect(document.getElementById('a1')).toBeNull();

    document.body.innerHTML =
      '<div data-live-announcer><div role="log"><div id="a2" role="img" aria-labelledby="gone"></div>' +
      '<div id="a3" role="img" aria-labelledby="here"></div></div></div><span id="here">x</span>';
    vi.advanceTimersByTime(150);
    expect(document.getElementById('a2')).toBeNull();
    expect(document.getElementById('a3')).not.toBeNull();
  });

  it('the delayed sweep does nothing once the document is gone (environment torn down)', () => {
    vi.useFakeTimers();
    dropDanglingAnnouncements();
    vi.stubGlobal('document', undefined);
    expect(() => vi.advanceTimersByTime(150)).not.toThrow();
  });
});
