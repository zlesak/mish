// @vitest-environment jsdom
import { act, cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelViewer } from '../../src/react/ModelViewer';
import { renderWithI18n } from '../i18n';

// #874: on a phone what the bar's buttons open lies below the whole bar, so it follows the bar in the page too.

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    init() {
      return Promise.resolve();
    }
    getCameraActions() {
      return null;
    }
    sync() {}
    setMaskOpacity() {}
    cancelLoading() {}
    dispose() {}
  },
}));

const media = { phone: true, change: new Set<() => void>() };

beforeEach(() => {
  media.phone = true;
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('width < 40rem') && media.phone;
    },
    addEventListener: (_type: string, listener: () => void) => media.change.add(listener),
    removeEventListener: (_type: string, listener: () => void) => media.change.delete(listener),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('ModelViewer on a phone', () => {
  it('puts what is opened after the buttons of the bar, and back beside its button on a wider screen', async () => {
    await renderWithI18n(
      <ModelViewer models={[]} activeModelId={null} activeTextureId={null} detectWebGL2={() => true} />,
    );
    const appearance = screen.getByRole('button', { name: 'Zobrazit vzhled' });
    const controls = screen.getByRole('button', { name: 'Zobrazit ovládání modelu', hidden: true });
    const opened = document.getElementById(appearance.getAttribute('aria-controls')!)!;
    const pad = document.getElementById(controls.getAttribute('aria-controls')!)!;
    expect(follows(controls, opened)).toBe(true);
    expect(follows(opened, pad)).toBe(true);

    media.phone = false;
    act(() => media.change.forEach((listener) => listener()));
    await waitFor(() => expect(follows(opened, controls)).toBe(true));
  });
});
