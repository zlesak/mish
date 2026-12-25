import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStageLayout } from '../../src/react/useStageLayout';

const phone = (matches: boolean) =>
  vi.stubGlobal('matchMedia', () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} }));

function setup() {
  const { result } = renderHook(useStageLayout);
  const appearance = { isOpen: () => true, hasFocus: () => false, close: vi.fn() };
  const panel = { close: vi.fn(() => true), shown: () => true, closeOnPhone: () => false, focusAreas: () => false };
  result.current.appearanceRef.current = appearance;
  result.current.panelRef.current = panel;
  return { layout: result.current, appearance, panel };
}

afterEach(() => vi.unstubAllGlobals());

describe('useStageLayout', () => {
  it('lets both stay open beside the model', () => {
    const { layout, appearance, panel } = setup();
    expect(layout.narrow).toBe(false);
    layout.onPanelShown();
    layout.onAppearanceOpen();
    expect(appearance.close).not.toHaveBeenCalled();
    expect(panel.close).not.toHaveBeenCalled();
  });

  it('keeps one of them on a phone: the one opened last', () => {
    phone(true);
    const { layout, appearance, panel } = setup();
    expect(layout.narrow).toBe(true);
    layout.onPanelShown();
    expect(appearance.close).toHaveBeenCalledOnce();
    layout.onAppearanceOpen();
    expect(panel.close).toHaveBeenCalledOnce();
  });
});
