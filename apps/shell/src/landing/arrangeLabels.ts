/**
 * Puts the callouts of the stage in the page where they are readable (labelLayout.ts). A name goes to the side of its
 * point that has room, a quiz letter may move beside its point; what fits nowhere is not shown.
 */
import { placeLabels, type Box } from './labelLayout';

/** What covers the stage and must stay readable is marked with this attribute. */
export const COVERS_STAGE = 'data-covers-stage';

/** Places of a letter around its point, in its own sizes: on it, beside it, and further out. */
const AROUND = [
  [0, -1],
  [0, 1],
  [1, 0],
  [-1, 0],
  [1, -1],
  [-1, -1],
  [1, 1],
  [-1, 1],
] as const;
const NUDGES = [[0, 0] as const, ...AROUND, ...AROUND.map(([x, y]) => [2 * x, 2 * y] as const)];
/** Half the side of the dot of a point, which another letter must not cover. */
const DOT = 7;
const MARGIN = 4;

interface Alternatives {
  readonly boxes: Box[];
  readonly apply: (index: number) => void;
  /** The dot of the label's point. */
  readonly point: Box;
}

/** Where a callout may be: the positions its attributes can give it, as boxes in the window. */
function alternatives(callout: HTMLElement): Alternatives | null {
  const chip = callout.lastElementChild as HTMLElement | null;
  const width = chip?.offsetWidth ?? 0;
  const height = chip?.offsetHeight ?? 0;
  if (!chip || !width || !height) return null;
  const { left: x, top: y } = callout.getBoundingClientRect();
  const box = (left: number, top: number): Box => ({ left, top, right: left + width, bottom: top + height });
  if (callout.dataset['letter'] !== undefined) {
    const places = NUDGES.map(([dx, dy]) => [dx * (width + MARGIN), dy * (height + MARGIN)] as const);
    return {
      boxes: places.map(([dx, dy]) => box(x - width / 2 + dx, y - height / 2 + dy)),
      point: { left: x - DOT, top: y - DOT, right: x + DOT, bottom: y + DOT },
      apply: (index) => {
        const [dx, dy] = places[index]!;
        callout.style.setProperty('--nudge-x', `${dx}px`);
        callout.style.setProperty('--nudge-y', `${dy}px`);
        callout.toggleAttribute('data-nudged', index > 0);
        // The line from the point to the moved letter.
        callout.style.setProperty('--lead-length', `${Math.hypot(dx, dy)}px`);
        callout.style.setProperty('--lead-angle', `${(Math.atan2(dy, dx) * 180) / Math.PI}deg`);
      },
    };
  }
  const sides = callout.dataset['side'] === 'left' ? ['left', 'right'] : ['right', 'left'];
  // A name stands above its point; with no room there, as far below it.
  const lift = chip.offsetTop < 0 ? -chip.offsetTop - height : chip.offsetTop;
  const places = [y - lift - height, y + lift].flatMap((top, below) =>
    sides.map((side) => ({ side, below: below === 1, box: box(side === 'right' ? x : x - width, top) })),
  );
  return {
    boxes: places.map((place) => place.box),
    // A name keeps off the points of the other labels, so it does not seem to name them.
    point: { left: x - DOT, top: y - DOT, right: x + DOT, bottom: y + DOT },
    apply: (index) => {
      const { side, below } = places[index]!;
      callout.dataset['at'] = side;
      callout.toggleAttribute('data-below', below);
    },
  };
}

/**
 * Arranges the callouts of one `layer` of the stage (the poster's or the live model's: the hidden poster must not take
 * the places), in their order in the page: the first one is the most important.
 */
export function arrangeLabels(stage: HTMLElement, layer: HTMLElement): void {
  const callouts = [...layer.querySelectorAll<HTMLElement>('[data-callout]')];
  if (callouts.length === 0) return;
  const rect = stage.getBoundingClientRect();
  const within = {
    left: rect.left + MARGIN,
    top: rect.top + MARGIN,
    right: rect.right - MARGIN,
    bottom: rect.bottom - MARGIN,
  };
  const covers = stage.ownerDocument.querySelectorAll<HTMLElement>(`[${COVERS_STAGE}]`);
  const blocked = [...covers].map((element) => element.getBoundingClientRect()).filter((r) => r.width && r.height);
  // All measuring first, then all writing: one layout per frame.
  const measured = callouts
    .filter((callout) => callout.dataset['behind'] === undefined)
    .flatMap((callout) => {
      const found = alternatives(callout);
      return found ? [{ callout, ...found }] : [];
    });
  const placed = placeLabels(
    measured.map(({ boxes }) => boxes),
    within,
    blocked,
    measured.map(({ point }) => point),
  );
  measured.forEach(({ callout, apply }, i) => {
    const index = placed[i]!;
    if (index !== null) apply(index);
    callout.dataset['visible'] = index === null ? 'false' : 'true';
  });
  for (const callout of callouts) if (callout.dataset['behind'] !== undefined) callout.dataset['visible'] = 'false';
}
