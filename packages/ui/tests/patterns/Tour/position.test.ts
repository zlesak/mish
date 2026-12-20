import { describe, expect, it } from 'vitest';
import {
  placeBubble,
  scrollAlignment,
  TOUR_GAP_PX,
  TOUR_MARGIN_PX,
  TOUR_TARGET_START_PX,
} from '../../../src/patterns/Tour/position';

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

  describe('a target too tall to sit next to (#474: a long list)', () => {
    const phone = { width: 320, height: 640 };
    const docked = (target: ReturnType<typeof rect>, view = viewport, scrolledToEnd = false) => {
      const position = placeBubble({ target, bubble, viewport: view, scrolledToEnd });
      expect(position.placement).toMatch(/^docked/);
      // The band of the screen the docked bubble covers.
      return position.placement === 'docked-top'
        ? { top: TOUR_MARGIN_PX, bottom: TOUR_MARGIN_PX + bubble.height }
        : { top: view.height - TOUR_MARGIN_PX - bubble.height, bottom: view.height - TOUR_MARGIN_PX };
    };
    const covers = (band: { top: number; bottom: number }, start: number) =>
      start < band.bottom && start + TOUR_TARGET_START_PX > band.top;
    const onPhone = (top: number, scrolledToEnd: boolean, view = phone) =>
      placeBubble({ target: rect(top, 10, 400), bubble, viewport: view, scrolledToEnd }).placement;

    it('is scrolled to its start, not to its centre (the centre would push its first rows out of view)', () => {
      expect(scrollAlignment({ target: rect(0, 10, 1500), bubble, viewport })).toBe('start');
      expect(scrollAlignment({ target: rect(0, 10, 500), bubble, viewport })).toBe('start');
      // A target that fits with the bubble below or above it stays centred, as before.
      expect(scrollAlignment({ target: rect(0, 10, 40), bubble, viewport })).toBe('center');
      // On a phone the bubble is docked to the bottom: a target that would sit under it goes to the top.
      expect(scrollAlignment({ target: rect(0, 10, 240), bubble, viewport: phone })).toBe('start');
      expect(scrollAlignment({ target: rect(0, 10, 40), bubble, viewport: phone })).toBe('center');
    });

    it('scrollAlignment boundary: centred while half the target, the gap, the bubble and the margin fit in half the screen', () => {
      // 800 / 2 = 400 = 360 / 2 + 12 + 200 + 8.
      expect(scrollAlignment({ target: rect(0, 10, 360), bubble, viewport })).toBe('center');
      expect(scrollAlignment({ target: rect(0, 10, 361), bubble, viewport })).toBe('start');
    });

    it('scrolled to its start, the docked bubble leaves its first rows visible', () => {
      // After the scroll to the start: the list begins at the top of the screen and runs past its bottom.
      expect(covers(docked(rect(0, 10, 1500)), 0)).toBe(false);
      expect(covers(docked(rect(0, 10, 1500), phone), 0)).toBe(false);
    });

    it('a target that starts under the bottom dock at the end of the page gets the bubble docked at the top', () => {
      const start = phone.height - 120;
      expect(onPhone(start, true)).toBe('docked-top');
      expect(covers(docked(rect(start, 10, 400), phone, true), start)).toBe(false);
    });

    it('while the page can still scroll the target higher, the bubble stays at the bottom (the step’s scroll moves it up)', () => {
      expect(onPhone(phone.height - 120, false)).toBe('docked');
    });

    it('phone boundaries: the top only when the first rows (TOUR_TARGET_START_PX) would be under the bottom dock and the top is clear', () => {
      // Bottom dock from 640 - 8 - 200 = 432: a start at 384 keeps its 48 px clear of it.
      expect(onPhone(432 - TOUR_TARGET_START_PX, true)).toBe('docked');
      expect(onPhone(432 - TOUR_TARGET_START_PX + 1, true)).toBe('docked-top');
      // A small target in the middle of the screen, its start clear of the bottom dock: stays at the bottom.
      expect(placeBubble({ target: rect(300, 10, 40), bubble, viewport: phone, scrolledToEnd: true }).placement).toBe(
        'docked',
      );
      // Top clear from 8 + 200 + 12 = 220 (a lower screen, so the start is covered there).
      const low = { width: 320, height: 450 };
      expect(onPhone(219, true, low)).toBe('docked');
      expect(onPhone(220, true, low)).toBe('docked-top');
    });

    it('never moves the bubble over the start when neither edge is clear of it (stays at the bottom)', () => {
      const tiny = { width: 320, height: 300 };
      expect(placeBubble({ target: rect(150, 10, 400), bubble, viewport: tiny, scrolledToEnd: true })).toEqual({
        placement: 'docked',
      });
    });

    it('a target scrolled out of view keeps the bottom dock', () => {
      expect(onPhone(-900, true)).toBe('docked');
      expect(onPhone(900, true)).toBe('docked');
    });

    it('on a wide screen the bubble never docks at the top (a target with room above it gets the bubble above)', () => {
      expect(placeBubble({ target: rect(500, 10, 1500), bubble, viewport, scrolledToEnd: true }).placement).toBe(
        'above',
      );
      expect(placeBubble({ target: rect(100, 10, 1500), bubble, viewport, scrolledToEnd: true }).placement).toBe(
        'docked',
      );
    });

    describe('the placement on every frame of the step’s smooth scroll never flips (review r1 MAJOR-1)', () => {
      /** Placements frame by frame as the target's start moves from `from` to `to`; the page ends at `endAt`. */
      const frames = (view: { width: number; height: number }, from: number, to: number, endAt?: number) => {
        const placements: string[] = [];
        for (let top = from; top >= to; top -= 17) {
          const atEnd = endAt !== undefined && top <= endAt;
          placements.push(onPhone(top, atEnd, view));
        }
        placements.push(onPhone(to, endAt !== undefined, view));
        return placements;
      };
      /** At most one change, and never from the top back to the bottom. */
      const stable = (placements: string[]) => {
        const changes = placements.filter((p, at) => at > 0 && p !== placements[at - 1]);
        expect(changes.length).toBeLessThanOrEqual(1);
        expect(placements.slice(placements.indexOf('docked-top')).every((p) => p === 'docked-top')).toBe(true);
      };

      for (const view of [
        { width: 320, height: 800 },
        { width: 320, height: 568 },
      ]) {
        it(`${view.width}×${view.height}: a long list brought from low on the screen to its start stays at the bottom`, () => {
          const placements = frames(view, view.height - 194, 0);
          expect(new Set(placements)).toEqual(new Set(['docked']));
        });

        it(`${view.width}×${view.height}: a list at the end of the page moves to the top once, when the scroll ends`, () => {
          const placements = frames(view, view.height - 40, view.height - 150, view.height - 150);
          stable(placements);
          expect(placements.at(-1)).toBe('docked-top');
        });
      }
    });
  });
});
