import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithI18n } from '../test/i18n';
import type { ViewerArea } from './areas';
import { NARROW_QUERY } from './AreaList';
import { ModelViewer } from './ModelViewer';

// M2-8: `areaList: 'collapsible'` folds the area list behind "Oblasti modelu (N)" on a narrow screen (a chapter on a
// phone); the default and wide screens keep the list open, so existing callers are unaffected.

const areas: ViewerArea[] = [
  { textureId: 'mask', color: '#ff0000', label: 'Hlavice' },
  { textureId: 'mask', color: '#00ff00', label: 'Krček' },
];

/** A matchMedia that answers `narrow` for the viewer's 40rem query. */
function screenWidth(narrow: boolean) {
  const listeners = new Set<() => void>();
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query === NARROW_QUERY ? narrow : false,
      media: query,
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    })),
  );
}

const viewer = (areaList?: 'shown' | 'collapsible') => (
  <ModelViewer
    models={[]}
    activeModelId={null}
    areas={areas}
    detectWebGL2={() => false}
    {...(areaList ? { areaList } : {})}
  />
);

describe('collapsible area list', () => {
  it('narrow + collapsible: a closed disclosure "Oblasti modelu (2)" that the keyboard opens', async () => {
    screenWidth(true);
    await renderWithI18n(viewer('collapsible'));
    const summary = screen.getByText('Oblasti modelu (2)');
    const details = summary.closest('details')!;
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    // The summary is the native disclosure control: focusable; the browser toggles it with Enter or a click and exposes
    // its state (jsdom does not implement the Enter key on it; e2e chapters-reader.spec opens it on a phone).
    summary.focus();
    expect(document.activeElement).toBe(summary);
    await userEvent.click(summary);
    expect(details.open).toBe(true);
    expect(screen.getByRole('button', { name: 'Krček' })).toBeTruthy();
  });

  it('default (shown) on a narrow screen: the list stays open, no disclosure', async () => {
    screenWidth(true);
    await renderWithI18n(viewer());
    expect(screen.queryByText('Oblasti modelu (2)')).toBeNull();
    expect(document.querySelector('details')).toBeNull();
    expect(screen.getByRole('button', { name: 'Hlavice' })).toBeTruthy();
  });

  it('collapsible on a wide screen: the list stays open', async () => {
    screenWidth(false);
    await renderWithI18n(viewer('collapsible'));
    expect(document.querySelector('details')).toBeNull();
    expect(screen.getByRole('group', { name: 'Oblasti modelu' })).toBeTruthy();
  });
});
