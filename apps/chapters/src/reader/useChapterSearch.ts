// The DOM side of the search in a chapter: every block the reader rendered (all steps are in the DOM, only the
// current one is shown) is searched with `findMatches`, each occurrence becomes a Range, and the occurrences are
// painted with the CSS Custom Highlight API (no markup is inserted into the content; where the API is missing the
// count, the jump and the announcement still work).
import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import { findMatches, searchQuery } from './search';

export interface Occurrence {
  /** Index of the reading step it is in. */
  step: number;
  range: Range;
}

/** Highlight names (CSS `::highlight(...)` in Reader.module.css). */
export const ALL_HIGHLIGHT = 'mish-chapter-search';
export const CURRENT_HIGHLIGHT = 'mish-chapter-search-current';

/** Attribute on the element that holds one step's rendered content (its children are the blocks' wrapper). */
export const STEP_CONTENT_ATTR = 'data-step-content';

function textPieces(block: Element): Text[] {
  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

/** Every occurrence of `query` in the rendered steps under `root`, in reading order. */
export function occurrencesIn(root: Element, query: string): Occurrence[] {
  if (!searchQuery(query)) return [];
  const found: Occurrence[] = [];
  for (const holder of root.querySelectorAll(`[${STEP_CONTENT_ATTR}]`)) {
    const step = Number(holder.getAttribute(STEP_CONTENT_ATTR));
    // ContentView renders one wrapper with a child per block; a match never spans two blocks.
    for (const block of holder.firstElementChild?.children ?? []) {
      const nodes = textPieces(block);
      for (const match of findMatches(
        nodes.map((n) => n.data),
        query,
      )) {
        const range = block.ownerDocument.createRange();
        range.setStart(nodes[match.start.piece]!, match.start.offset);
        range.setEnd(nodes[match.end.piece]!, match.end.offset);
        found.push({ step, range });
      }
    }
  }
  return found;
}

type Registry = { set(name: string, value: unknown): void; delete(name: string): void };
const registry = (): Registry | undefined =>
  typeof CSS !== 'undefined' && 'highlights' in CSS
    ? (CSS as unknown as { highlights: Registry }).highlights
    : undefined;
const HighlightCtor = (): (new (...ranges: Range[]) => unknown) | undefined =>
  (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;

export interface ChapterSearch {
  query: string;
  /** Sets the query and searches the rendered chapter (an event handler: the DOM is already there). */
  setQuery: (query: string) => void;
  /** Steps of the occurrences in reading order (for the counts; the Ranges are taken fresh from the DOM). */
  occurrences: readonly { step: number }[];
  /** Index of the occurrence the reader moved to, or null before the first Další / Předchozí. */
  active: number | null;
  next: () => void;
  previous: () => void;
  /** Occurrences per step (badges in "Obsah kapitoly"). */
  perStep: ReadonlyMap<number, number>;
}

/**
 * Search state over the rendered chapter (the reader remounts for another chapter or version). `onReveal(step)` is
 * called when the active occurrence is in another step (the reader moves there); once it is shown, the occurrence is
 * scrolled into view. Ranges are taken from the DOM again whenever it may have been re-rendered (`renderKey`: the
 * step on screen, the areas of its model): an area link turns from a button into plain text and back, which detaches
 * the text nodes a stored Range pointed at (DEVCR-M2-8 MINOR 1). The order of occurrences does not change with that,
 * because the text does not.
 */
export function useChapterSearch(
  root: RefObject<Element | null>,
  currentStep: number,
  onReveal: (step: number) => void,
  renderKey: unknown,
): ChapterSearch {
  const [query, setQuery] = useState('');
  const [occurrences, setOccurrences] = useState<readonly { step: number }[]>([]);
  const [active, setActive] = useState<number | null>(null);

  const search = useCallback(
    (value: string) => {
      setQuery(value);
      setOccurrences(root.current ? occurrencesIn(root.current, value).map(({ step }) => ({ step })) : []);
      setActive(null);
    },
    [root],
  );

  const activeStep = active === null ? undefined : occurrences[active]?.step;

  // Paint every occurrence and, stronger, the active one, from the DOM as it is now.
  useEffect(() => {
    const highlights = registry();
    const Highlight = HighlightCtor();
    if (!highlights || !Highlight || !root.current || occurrences.length === 0) return;
    const fresh = occurrencesIn(root.current, query);
    highlights.set(ALL_HIGHLIGHT, new Highlight(...fresh.map((o) => o.range)));
    const current = active === null ? undefined : fresh[active];
    if (current) highlights.set(CURRENT_HIGHLIGHT, new Highlight(current.range));
    else highlights.delete(CURRENT_HIGHLIGHT);
    return () => {
      highlights.delete(ALL_HIGHLIGHT);
      highlights.delete(CURRENT_HIGHLIGHT);
    };
  }, [root, query, occurrences, active, currentStep, renderKey]);

  // Show the step of the active occurrence, then bring the occurrence into view.
  useEffect(() => {
    if (active === null || activeStep === undefined || !root.current) return;
    if (activeStep !== currentStep) {
      onReveal(activeStep);
      return;
    }
    const element = occurrencesIn(root.current, query)[active]?.range.startContainer.parentElement;
    if (typeof element?.scrollIntoView === 'function') element.scrollIntoView({ block: 'center' });
    // renderKey is left out on purpose: a re-render of the same step must not scroll the reader back.
  }, [root, query, active, activeStep, currentStep, onReveal]);

  const perStep = useMemo(() => {
    const counts = new Map<number, number>();
    for (const o of occurrences) counts.set(o.step, (counts.get(o.step) ?? 0) + 1);
    return counts;
  }, [occurrences]);

  const count = occurrences.length;
  return {
    query,
    setQuery: search,
    occurrences,
    active,
    perStep,
    next: () => {
      if (count > 0) setActive((a) => (a === null ? 0 : (a + 1) % count));
    },
    previous: () => {
      if (count > 0) setActive((a) => (a === null ? count - 1 : (a - 1 + count) % count));
    },
  };
}
