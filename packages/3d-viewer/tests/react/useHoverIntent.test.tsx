// The tooltips of the scene controls: they show for a resting mouse, never at once, never for touch or a drag, and
// they do not stay behind after a press or when the pointer is seen elsewhere.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TIP_DELAY_MS, useHoverIntent } from '../../src/react/useHoverIntent';

function Probe() {
  const { hovered, handlers } = useHoverIntent();
  return (
    <div>
      <button type="button" {...handlers}>
        target
      </button>
      <span data-testid="state">{String(hovered)}</span>
      <i data-testid="elsewhere" />
    </div>
  );
}

const rest = (ms = TIP_DELAY_MS + 50) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const state = () => screen.getByTestId('state').textContent;

afterEach(cleanup);

describe('useHoverIntent', () => {
  it('shows only after the mouse has rested, not at once', async () => {
    render(<Probe />);
    fireEvent.pointerEnter(screen.getByRole('button'), { pointerType: 'mouse' });
    expect(state()).toBe('false');
    await rest();
    expect(state()).toBe('true');
  });

  it('does not show when the pointer passes, for touch, or with a button already down', async () => {
    render(<Probe />);
    const target = screen.getByRole('button');
    fireEvent.pointerEnter(target, { pointerType: 'mouse' });
    fireEvent.pointerLeave(target);
    await rest();
    expect(state()).toBe('false');
    fireEvent.pointerEnter(target, { pointerType: 'touch' });
    await rest();
    expect(state()).toBe('false');
    fireEvent.pointerEnter(target, { pointerType: 'mouse', buttons: 1 });
    await rest();
    expect(state()).toBe('false');
  });

  it('goes at once on a press and when the pointer is seen anywhere else', async () => {
    render(<Probe />);
    const target = screen.getByRole('button');
    fireEvent.pointerEnter(target, { pointerType: 'mouse' });
    await rest();
    fireEvent.pointerDown(target);
    expect(state()).toBe('false');
    fireEvent.pointerEnter(target, { pointerType: 'mouse' });
    await rest();
    expect(state()).toBe('true');
    // No pointerleave was reported (the control may have been hidden under the pointer): a move elsewhere ends it.
    fireEvent.pointerMove(screen.getByTestId('elsewhere'));
    expect(state()).toBe('false');
  });
});
