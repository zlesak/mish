// @vitest-environment jsdom
// #775: the loading page of a section stayed at the bottom of a scrolled page, its message above the window.
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageLoading } from '../../src/layout/PageLoading';
import { RENDERED_LOCATION_ATTRIBUTE } from '../../src/layout/renderedLocation';

vi.mock('../../src/layout/ShellPage', () => ({ ShellPage: () => null }));
vi.mock('@mish/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const scrollTo = vi.fn();
describe('a loading page', () => {
  beforeEach(() => {
    scrollTo.mockClear();
    vi.stubGlobal('scrollTo', scrollTo);
  });
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute(RENDERED_LOCATION_ATTRIBUTE);
    vi.unstubAllGlobals();
  });

  it('starts at the top when it comes after another page', () => {
    document.documentElement.setAttribute(RENDERED_LOCATION_ATTRIBUTE, '/');
    render(<PageLoading />);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, left: 0, behavior: 'instant' });
  });

  it('leaves the scroll of a page opened or reloaded to the browser', () => {
    render(<PageLoading />);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
