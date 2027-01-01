// The DOM side of the search in a chapter: every block the reader rendered (all steps are in the DOM, only the
// current one is shown) is searched with `findMatches`, each occurrence becomes a Range, and the occurrences are
// painted with the CSS Custom Highlight API (no markup is inserted into the content; where the API is missing the
// count, the jump and the announcement still work).
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useSearchParams } from 'react-router';
import { SEARCH_PARAM } from '../routes';
import { searchWords } from '@mish/content';
import { revealInText } from './revealInText';
import { findMatches, searchQuery, type TextMatch, type TextPosition } from './search';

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
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // The origin under a picture is not a part of the text (CH-069).
    if (!node.parentElement?.closest('[data-search-skip]')) nodes.push(node as Text);
  }
  return nodes;
}

const before = (a: TextPosition, b: TextPosition) => a.piece < b.piece || (a.piece === b.piece && a.offset < b.offset);

/**
 * Occurrences of each word of `words` in one block, in reading order; a word inside another one's occurrence is not
 * an occurrence of its own (no overlaps).
 */
function wordMatches(pieces: readonly string[], words: readonly string[]): TextMatch[] {
  const all = words.flatMap((word) => findMatches(pieces, word));
  all.sort((a, b) => (before(a.start, b.start) ? -1 : before(b.start, a.start) ? 1 : before(b.end, a.end) ? -1 : 1));
  const out: TextMatch[] = [];
  for (const match of all) {
    const last = out[out.length - 1];
    if (last !== undefined && before(match.start, last.end)) continue;
    out.push(match);
  }
  return out;
}

/**
 * How a query is matched: `phrase` (the reader's own search box) as one piece; `words` (a search result opened with
 * `?q=`) each word on its own (DEVCR-PV-11 MINOR-1), as the API's search and its snippets match them (SRC-001),
 * so a snippet link with `?q=mozecek ridi` highlights both words wherever they are.
 */
export type SearchMode = 'phrase' | 'words';

/** Every occurrence of `query` (by `mode`) in the rendered steps under `root`, in reading order. */
export function occurrencesIn(root: Element, query: string, mode: SearchMode = 'phrase'): Occurrence[] {
  if (!searchQuery(query)) return [];
  const words = mode === 'words' ? searchWords(query) : [query];
  const found: Occurrence[] = [];
  for (const holder of root.querySelectorAll(`[${STEP_CONTENT_ATTR}]`)) {
    const step = Number(holder.getAttribute(STEP_CONTENT_ATTR));
    // ContentView renders one wrapper with a child per block; a match never spans two blocks.
    for (const block of holder.firstElementChild?.children ?? []) {
      const nodes = textPieces(block);
      for (const match of wordMatches(
        nodes.map((n) => n.data),
        words,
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
 *
 * PV-11 (#53), #1058: the chapters listing opens the reader with `?q=`; that query is searched once when the chapter is
 * on screen. Its first occurrence in the current step, else the first one anywhere (its step is then shown), becomes
 * the active one. A query the text does not have (found by the name only) starts no search. What the reader types
 * afterwards wins. `fromAddress` is false on an arrival whose address named a place (a reload, Back, a link to a
 * `?subchapter=` or a fragment): it is searched the same, but the reader is not moved until they ask for an occurrence.
 */
export function useChapterSearch(
  root: RefObject<Element | null>,
  currentStep: number,
  onReveal: (step: number) => void,
  renderKey: unknown,
  fromAddress = true,
): ChapterSearch {
  const [query, setQuery] = useState('');
  const [occurrences, setOccurrences] = useState<readonly { step: number }[]>([]);
  const [active, setActive] = useState<number | null>(null);
  // #1058: the reader is moved only to an occurrence newly asked for (an arrival without a place, next, previous): one
  // request, used up once shown, so that they may leave it afterwards. A new object each time, also for the same one.
  const [request, setRequest] = useState<object | null>(null);
  const shownRef = useRef<object | null>(null);
  // DEVCR-PV-11 NIT-B: word by word only for the query of `?q=`; what the reader types is one phrase.
  const [mode, setMode] = useState<SearchMode>('phrase');

  const search = useCallback(
    (value: string) => {
      setQuery(value);
      setMode('phrase');
      setOccurrences(root.current ? occurrencesIn(root.current, value).map(({ step }) => ({ step })) : []);
      setActive(null);
    },
    [root],
  );

  const [params] = useSearchParams();
  const fromUrl = params.get(SEARCH_PARAM) ?? '';
  const appliedUrlRef = useRef(false);
  useEffect(() => {
    if (appliedUrlRef.current || !searchQuery(fromUrl) || !root.current) return;
    appliedUrlRef.current = true;
    const found = occurrencesIn(root.current, fromUrl, 'words').map(({ step }) => ({ step }));
    const here = found.findIndex((o) => o.step === currentStep);
    // A word the text does not have (found by the name only) leaves the reader as it is.
    setQuery(found.length > 0 ? fromUrl : '');
    setMode('words');
    setOccurrences(found);
    const first = fromAddress && found.length > 0 ? 0 : null;
    setActive(here >= 0 ? here : first);
    setRequest(fromAddress ? {} : null);
  }, [root, fromUrl, currentStep, fromAddress]);

  const activeStep = active === null ? undefined : occurrences[active]?.step;

  // Paint every occurrence and, stronger, the active one, from the DOM as it is now.
  useEffect(() => {
    const highlights = registry();
    const Highlight = HighlightCtor();
    if (!highlights || !Highlight || !root.current || occurrences.length === 0) return;
    const fresh = occurrencesIn(root.current, query, mode);
    highlights.set(ALL_HIGHLIGHT, new Highlight(...fresh.map((o) => o.range)));
    const current = active === null ? undefined : fresh[active];
    if (current) highlights.set(CURRENT_HIGHLIGHT, new Highlight(current.range));
    else highlights.delete(CURRENT_HIGHLIGHT);
    return () => {
      highlights.delete(ALL_HIGHLIGHT);
      highlights.delete(CURRENT_HIGHLIGHT);
    };
  }, [root, query, mode, occurrences, active, currentStep, renderKey]);

  // Show the step of the occurrence asked for, then bring it into view.
  useEffect(() => {
    if (request === null || shownRef.current === request) return;
    if (active === null || activeStep === undefined || !root.current) return;
    if (activeStep !== currentStep) {
      onReveal(activeStep);
      return;
    }
    const range = occurrencesIn(root.current, query, mode)[active]?.range;
    shownRef.current = request;
    if (range) revealInText(range);
    // renderKey is left out on purpose: a re-render of the same step must not scroll the reader back.
  }, [root, query, mode, request, active, activeStep, currentStep, onReveal]);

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
      setRequest({});
      if (count > 0) setActive((a) => (a === null ? 0 : (a + 1) % count));
    },
    previous: () => {
      setRequest({});
      if (count > 0) setActive((a) => (a === null ? count - 1 : (a - 1 + count) % count));
    },
  };
}
