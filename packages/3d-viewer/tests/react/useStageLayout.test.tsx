import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStageLayout } from '../../src/react/useStageLayout';

const phone = (matches: boolean) =>
  vi.stubGlobal('matchMedia', () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} }));

function setup() {
  const { result } = renderHook(useStageLayout);
  const appearance = { isOpen: () => true, hasFocus: () => false, close: vi.fn(), wanted: () => true, drop: vi.fn() };
  const panel = {
    close: vi.fn(() => true),
    shown: () => true,
    hasFocus: () => false,
    wanted: () => true,
    touched: () => false,
    tucked: () => false,
    drop: vi.fn(),
    closeOnPhone: () => false,
    focusAreas: () => false,
  };
  result.current.appearanceRef.current = appearance;
  result.current.panelRef.current = panel;
  return { layout: result.current, appearance, panel };
}

afterEach(() => vi.unstubAllGlobals());

describe('useStageLayout', () => {
  it('lets both stay open beside the model', () => {
    const { layout, appearance, panel } = setup();
    expect(layout.narrow).toBe(false);
    layout.choose('panel', true);
    layout.choose('appearance', true);
    expect(appearance.close).not.toHaveBeenCalled();
    expect(panel.close).not.toHaveBeenCalled();
  });

  it('keeps one of them on a phone: the one opened last', () => {
    phone(true);
    const { layout, appearance, panel } = setup();
    expect(layout.narrow).toBe(true);
    layout.choose('panel', true);
    expect(appearance.close).toHaveBeenCalledOnce();
    layout.choose('appearance', true);
    expect(panel.close).toHaveBeenCalledOnce();
  });

  it('passes a focus that the narrower layout hides to the toggle of the panel', () => {
    const media = { matches: false, change: () => {} };
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return media.matches;
      },
      addEventListener: (_type: string, listener: () => void) => (media.change = listener),
      removeEventListener: () => {},
    }));
    render(<Rail />);
    screen.getByRole('textbox').focus();
    act(() => {
      media.matches = true;
      media.change();
    });
    expect(document.activeElement).toBe(screen.getByRole('button'));
  });
});

/** A rail whose field a phone moves (and so blurs) and hides, as the stage and its panel do. */
function Rail() {
  const { railRef, narrow } = useStageLayout();
  const toggle = (
    <div key="toggle" data-panel-toggle="panel">
      <button type="button">Panel</button>
    </div>
  );
  const part = (
    <div key="part" hidden={narrow}>
      <input aria-label="Hledat" />
    </div>
  );
  return <div ref={railRef}>{narrow ? [toggle, part] : [part, toggle]}</div>;
}
