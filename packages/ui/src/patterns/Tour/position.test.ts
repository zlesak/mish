import { describe, expect, it } from 'vitest';
import { placeBubble, TOUR_GAP_PX, TOUR_MARGIN_PX } from './position';

const bubble = { width: 300, height: 200 };
const viewport = { width: 1280, height: 800 };
const rect = (top: number, left: number, height = 40, width = 120) => ({
  top,
  left,
  bottom: top + height,
  right: left + width,
});

describe('placeBubble (#456)', () => {
  it('puts the bubble below the target when there is room', () => {
    expect(placeBubble({ target: rect(100, 200), bubble, viewport })).toEqual({
      placement: 'below',
      top: 140 + TOUR_GAP_PX,
      left: 200,
    });
  });

  it('above the target when there is no room below', () => {
    expect(placeBubble({ target: rect(700, 200), bubble, viewport })).toEqual({
      placement: 'above',
      top: 700 - TOUR_GAP_PX - 200,
      left: 200,
    });
  });

  it('keeps the bubble inside the viewport horizontally', () => {
    expect(placeBubble({ target: rect(100, 1200), bubble, viewport }).left).toBe(1280 - 300 - TOUR_MARGIN_PX);
    expect(placeBubble({ target: rect(100, -50), bubble, viewport }).left).toBe(TOUR_MARGIN_PX);
  });

  it('docks to the bottom of the screen at 320 px, for a step without a target and for a target taller than the room', () => {
    expect(placeBubble({ target: rect(100, 10), bubble, viewport: { width: 320, height: 640 } })).toEqual({
      placement: 'docked',
    });
    expect(placeBubble({ target: null, bubble, viewport })).toEqual({ placement: 'docked' });
    expect(placeBubble({ target: rect(100, 10, 690), bubble, viewport })).toEqual({ placement: 'docked' });
  });

  it('docks while the target is scrolled out of view', () => {
    expect(placeBubble({ target: rect(-500, 10), bubble, viewport }).placement).toBe('docked');
    expect(placeBubble({ target: rect(1500, 10), bubble, viewport }).placement).toBe('docked');
  });
});
