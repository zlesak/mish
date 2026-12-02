import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import {
  countActive,
  emptyValue,
  parseFilters,
  writeFilters,
  type FilterSchema,
  type FilterValue,
  type FilterValues,
} from './filterState';

/**
 * Where the query parameters come from and go to. Same shape as react-router's `useSearchParams()`, so a remote passes
 * that directly (the router stays the owner of history); `useBrowserSearchParams` is the router-less version.
 */
export type SearchParamsAdapter = readonly [
  URLSearchParams,
  (next: URLSearchParams, options?: { replace?: boolean }) => void,
];

export interface FilterState<S extends FilterSchema> {
  values: FilterValues<S>;
  /**
   * Changes fields. A choice (toggle, select, chip removal) adds a history entry, so Back returns to the previous
   * filter. `typing: true` (the search box) adds one entry when typing starts and replaces it on every further key,
   * so Back does not walk back letter by letter.
   */
  update: (patch: Partial<FilterValues<S>>, options?: { typing?: boolean }) => void;
  /** Resets the given fields (default: all) to their empty values in one history entry. */
  clear: (keys?: readonly (keyof S & string)[]) => void;
  /** How many of the given fields are set (the count on the "Filters" button). */
  activeCount: (keys: readonly (keyof S & string)[]) => number;
}

/** Filter state of a listing kept in the URL (#91). Unknown parameters are ignored and kept. */
export function useFilterState<S extends FilterSchema>(schema: S, adapter: SearchParamsAdapter): FilterState<S> {
  const [params, setParams] = adapter;
  const values = useMemo(() => parseFilters(schema, params), [schema, params]);
  // What this hook wrote to the URL, oldest first, and how far the router has caught up with it. A router may render
  // the new URL later than the next event (react-router wraps navigation in a transition), so a write must build on
  // the last URL written, not on `params`, and the URL `params` shows may be any of the written ones. A URL that is
  // not among them, or an older one than already seen (Back, a link), ends the session: the next write starts from
  // it. `typedKey` is the text field whose typing wrote the last entry; the next key in the same field replaces it.
  const writesRef = useRef<{ list: string[]; seen: number; typedKey: string | null } | null>(null);
  const current = params.toString();

  useLayoutEffect(() => {
    const writes = writesRef.current;
    if (!writes) return;
    const index = writes.list.lastIndexOf(current);
    if (index >= writes.seen) writes.seen = index;
    else writesRef.current = null;
  }, [current]);

  const update = useCallback<FilterState<S>['update']>(
    (patch, options) => {
      const writes = writesRef.current;
      const index = writes ? writes.list.lastIndexOf(current) : -1;
      const inSync = writes !== null && index >= writes.seen;
      const base = inSync ? writes.list.at(-1)! : current;
      const next = writeFilters(schema, patch, new URLSearchParams(base));
      const search = next.toString();
      if (search === base) return;
      const keys = Object.keys(patch);
      const typedKey = options?.typing && keys.length === 1 ? keys[0]! : null;
      const continues = typedKey !== null && inSync && writes.typedKey === typedKey;
      setParams(next, { replace: continues });
      writesRef.current = inSync
        ? { list: [...writes.list.slice(index), search], seen: 0, typedKey }
        : { list: [current, search], seen: 0, typedKey };
    },
    [schema, current, setParams],
  );

  const clear = useCallback<FilterState<S>['clear']>(
    (keys) => {
      const patch: Record<string, FilterValue> = {};
      for (const key of keys ?? Object.keys(schema)) patch[key] = emptyValue(schema[key]!);
      update(patch as Partial<FilterValues<S>>);
    },
    [schema, update],
  );

  const activeCountOf = useCallback<FilterState<S>['activeCount']>(
    (keys) => countActive(schema, values, keys),
    [schema, values],
  );

  return { values, update, clear, activeCount: activeCountOf };
}

const CHANGE_EVENT = 'mish:searchparams';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

const currentSearch = () => window.location.search;

/**
 * Query parameters of `window.location` with `history.pushState` / `replaceState` (Storybook, tests, pages without
 * a router). Inside a react-router app use the router's `useSearchParams()` instead, so the router sees the change.
 */
export function useBrowserSearchParams(): SearchParamsAdapter {
  const search = useSyncExternalStore(subscribe, currentSearch, () => '');
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const set = useCallback((next: URLSearchParams, options?: { replace?: boolean }) => {
    const query = next.toString();
    const url = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
    if (options?.replace) window.history.replaceState(window.history.state, '', url);
    else window.history.pushState(window.history.state, '', url);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);
  return useMemo(() => [params, set] as const, [params, set]);
}
