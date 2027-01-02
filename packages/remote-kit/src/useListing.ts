// What the pages with a list do alike around their filters: the URL state, the page links, the remembered scope, the
// shortened search text, the names seen so far and the chips. Each keeps its own schema, query and texts.
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { browserStorage } from '@mish/auth';
import {
  useFilterState,
  useSearchShortenedText,
  writeFilters,
  type FilterChip,
  type FilterSchema,
  type FilterValues,
} from '@mish/ui/filter-bar';
import { pageOf, type scopeMemory } from './listing';

const storage = () => browserStorage('localStorage');

/** `enabled`: this viewer has the scope switch; the rest is the listing's `scopeMemory`. */
type ScopeChoice<V extends string> = { enabled: boolean } & ReturnType<typeof scopeMemory<V>>;

/**
 * The URL state of a listing. `path` is the address of its first page without a filter. Every change through `update`
 * goes back to the first page. The schema has `q`, `page` and, where `scope` is given, the enum `scope`.
 */
export function useListing<S extends FilterSchema, V extends string = never>(
  schema: S,
  { path, scope }: { path: string; scope?: ScopeChoice<V> },
) {
  const [params, setParams] = useSearchParams();
  const filters = useFilterState(schema, [params, setParams]);
  const { q, page, owner } = filters.values as { q: string; page: string; owner?: readonly string[] };
  const update = (patch: Partial<FilterValues<S>>, typing = false) =>
    filters.update({ ...patch, page: '' }, { typing });

  // #57: the chosen scope is remembered on the device. Applied once to a listing opened without a scope in its URL,
  // replacing the history entry (Back must not land on the listing before it).
  const appliedRef = useRef(false);
  const enabled = scope?.enabled ?? false;
  const rememberedScope = scope?.rememberedScope;
  useEffect(() => {
    if (appliedRef.current || !enabled) return;
    appliedRef.current = true;
    const remembered = rememberedScope?.(storage());
    const field = schema.scope;
    if (remembered && field?.kind === 'enum' && remembered !== field.defaultValue && !params.has('scope'))
      setParams(writeFilters(schema, { scope: remembered } as Partial<FilterValues<S>>, params), { replace: true });
  }, [enabled, rememberedScope, schema, params, setParams]);

  // A chosen owner says whose items are shown: the switch and its chip must not say "mine" beside it.
  const everyone = schema.scope?.kind === 'enum' ? schema.scope.defaultValue : undefined;
  const values =
    owner?.length && everyone ? ({ ...filters.values, scope: everyone } as FilterValues<S>) : filters.values;
  const setScope = (value: string) => {
    scope?.rememberScope(storage(), value as V);
    const dropOwner = owner?.length && value !== everyone ? { owner: [] } : {};
    update({ scope: value, ...dropOwner } as unknown as Partial<FilterValues<S>>);
  };
  const pageHref = (n: number) => {
    const next = writeFilters(schema, { page: n > 1 ? String(n) : '' } as Partial<FilterValues<S>>, params).toString();
    return next ? `?${next}` : path;
  };
  // #391, #409: the request carries at most MAX_SEARCH_TEXT characters; the box and the link keep the whole text.
  const shortenedText = useSearchShortenedText();
  const searchNotice = shortenQuery(q, MAX_SEARCH_TEXT).shortened ? shortenedText(MAX_SEARCH_TEXT) : null;

  return { filters, values, update, setScope, page: pageOf({ page }), pageHref, searchNotice };
}

/**
 * The names by id in the answers seen so far: a filter offers them and its chip shows them also when the page shown no
 * longer has them. `nameOf` gives the id and name of an element; one without either is left out.
 */
export function useSeenAuthors<E>(
  answer: { elements: readonly E[] } | undefined,
  nameOf: (element: E) => readonly [id: string | null | undefined, name: string | null | undefined],
): ReadonlyMap<string, string> {
  // Collected while rendering a new answer (React's "adjust state on a prop change" pattern).
  const [seen, setSeen] = useState<{ from: unknown; names: ReadonlyMap<string, string> }>(() => ({
    from: null,
    names: new Map(),
  }));
  if (answer && seen.from !== answer) {
    const names = new Map(seen.names);
    // An answer without a list (e.g. a page of a proxy with 200) adds no name, here and in ListingBody shows empty.
    for (const element of answer.elements ?? []) {
      const [id, name] = nameOf(element);
      if (id && name != null) names.set(id, name);
    }
    setSeen({ from: answer, names });
  }
  return seen.names;
}

/**
 * One criterion as chips. A string `label` is one chip, removed by emptying the field (or by `onRemove`); a function is
 * one chip per value of a multi-value criterion (#253), and removing it keeps the other values.
 */
interface ChipDefinition<F> {
  id: keyof F & string;
  label: string | ((value: string) => string);
  onRemove?: () => void;
}

/** The chips of the filter bar in the order of the definitions; a falsy one (its filter is not set) is left out. */
export function filterChips<F extends object>(
  definitions: readonly (ChipDefinition<F> | false | '' | null | undefined)[],
  values: F,
  { update, removeLabel }: { update: (patch: Partial<F>) => void; removeLabel: (label: string) => string },
): FilterChip[] {
  const chip = (id: string, label: string, onRemove: () => void): FilterChip => ({
    id,
    label,
    removeLabel: removeLabel(label),
    onRemove,
  });
  return definitions.flatMap((definition) => {
    if (!definition) return [];
    const { id, label, onRemove = () => update({ [id]: '' } as Partial<F>) } = definition;
    if (typeof label === 'string') return [chip(id, label, onRemove)];
    const chosen = values[id] as readonly string[];
    return chosen.map((value) =>
      chip(`${id}:${value}`, label(value), () => update({ [id]: chosen.filter((v) => v !== value) } as Partial<F>)),
    );
  });
}
