import { Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { filterGlyph } from '../../internal/glyphs';
import { Icon, SvgIcon } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import { Chip } from '../../primitives/Chip/Chip';
import field from '../../primitives/Field/Field.module.css';
import hidden from '../../internal/a11y.module.css';
import styles from './FilterBar.module.css';

export interface FilterOption {
  id: string;
  label: string;
}

export interface FilterChip {
  /** Stable id (usually the filter key), so focus can move to the neighbour after a removal. */
  id: string;
  /** e.g. "Moje", "Upraveno od 1. 11. 2026", „Hledání: „femur““. */
  label: string;
  /** e.g. "Odebrat filtr Moje". */
  removeLabel: string;
  onRemove: () => void;
}

export interface FilterBarProps {
  /** Name of the search landmark, e.g. "Hledat a filtrovat modely". */
  label: string;
  search: {
    label: string;
    placeholder?: string;
    value: string;
    /** Every key (or the text after `debounceMs`); pass it to `update({ q }, { typing: true })` (one history entry). */
    onChange: (value: string) => void;
    /**
     * #253: wait this long after the last key before `onChange` (the box shows every key at once; Enter sends at once).
     * The listing then asks the API once per pause, not once per letter. Default 0: every key at once.
     */
    debounceMs?: number;
  };
  /**
   * #448: a small control right after the search field, in the same row (e.g. the chapters' "i v obsahu" checkbox,
   * which changes what the search looks in). On a bar under 28 rem (phones) the search takes a line of its own, the
   * addon and the end controls follow on the next; wider, all stay in one row. Absent: nothing is rendered.
   */
  searchAddon?: ReactNode;
  /** Quick switch "Vše / Moje / Moje koncepty" (teachers only). Rendered only when it has options. */
  scope?: { label: string; options: readonly FilterOption[]; value: string; onChange: (id: string) => void };
  /** The "Filtry" button and its panel with the less frequent criteria (the fields are the children). */
  panel?: {
    buttonLabel: string;
    /** Number of active criteria inside the panel, shown on the button. */
    activeCount: number;
    /** Spoken with the count, e.g. (n) => `${n} aktivní` (ICU plural from the catalogue). */
    activeCountLabel: (count: number) => string;
    /**
     * Fields: FilterSelect, DateField, Checkbox. Rendered only while the panel is open, inside Suspense, so they may
     * be `React.lazy` components loaded on the first open (keeps them out of the listing's first load, nfr.md).
     */
    children: ReactNode;
    /**
     * Button that closes the panel, e.g. "Zobrazit 9 modelů". Optional since #253: filters apply at once, so a listing
     * leaves it out (the count stays in the live region above the list). The footer is shown only with a button.
     */
    applyLabel?: string;
    /** "Zrušit filtry v panelu"; optional since #253 ("Zrušit všechny filtry" by the chips is enough). */
    clearLabel?: string;
    onClear?: () => void;
    /** Opened at first render (stories, a link to the open panel). */
    defaultOpen?: boolean;
  };
  sort?: { label: string; options: readonly FilterOption[]; value: string; onChange: (id: string) => void };
  /** "Nalezeno 9 kapitol" (ICU plural from the catalogue); a polite live region announces every change. */
  resultCount: string;
  /**
   * The listing's request failed and there is nothing to count (#425): the count's live region stays in the page but
   * says nothing, so a screen reader hears the listing's error, not "Počítám…" next to it. Pass
   * `query.isError && !query.data`: rows still in the cache after a failed refetch of the same page stay on screen and
   * are still counted (after a failed change of page or filter there are none: `keepPreviousData` keeps rows only while
   * the new request is pending). A listing that replaces its rows on some errors passes those errors too.
   */
  failed?: boolean;
  /** Active filters, each removable. */
  chips?: readonly FilterChip[];
  /** "Zrušit vše", shown while there is a chip. */
  clearAll?: { label: string; onClear: () => void };
}

/**
 * The one filter bar of every listing (#91, boards Filtry and FiltryUkazka): search, quick switch, the "Filtry"
 * panel, sorting; under it the result count (live region) and the active filters as removable chips. Native
 * controls only (no popover: the panel opens in the page flow), so it costs little in every listing route.
 * State lives in the URL through `useFilterState`; the bar only renders it.
 *
 * Which field for a panel criterion (#283): a few fixed values (Stav, Použití) are `FilterSelect` or, for several at once,
 * `FilterMultiSelect` (checkboxes); a criterion with many values (Autor, Model, Kapitola, Kvíz, Student) is a
 * `FilterComboBox` from `@mish/ui/filter-combo-box`: type to narrow the list, picked values are removable tags, the
 * panel keeps its height. Same `values` / `onChange` as `FilterMultiSelect`, so the URL parameters do not change.
 */
/**
 * Whether the bar is narrower than 40 rem (the same breakpoint as the container query in the CSS): there the quick
 * switch and the sorting move into the panel, so the row keeps only the search and the filter button. Measured before
 * the first paint; without ResizeObserver (tests) the bar counts as wide.
 */
function useNarrow(ref: RefObject<HTMLElement | null>) {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => setNarrow(element.getBoundingClientRect().width < NARROW_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return narrow;
}

const NARROW_PX = 640;

export function FilterBar({
  label,
  search,
  searchAddon,
  scope,
  panel,
  sort,
  resultCount,
  failed = false,
  chips = [],
  clearAll,
}: FilterBarProps) {
  const baseId = useId();
  const panelId = `${baseId}-panel`;
  const searchId = `${baseId}-search`;
  const sortId = `${baseId}-sort`;
  const [open, setOpen] = useState(panel?.defaultOpen ?? false);
  const [searchText, typeSearch, flushSearch] = useDebouncedDraft(
    search.value,
    search.onChange,
    search.debounceMs ?? 0,
  );
  const barRef = useRef<HTMLFormElement>(null);
  const narrow = useNarrow(barRef) && !!panel;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const chipButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  // After a chip is removed its button is gone: focus moves to the chip that took its place, the previous one,
  // or the search box (WCAG 2.4.3), instead of falling to <body>.
  const removedRef = useRef<{ index: number; ids: string } | null>(null);
  const chipIds = chips.map((c) => c.id).join('\n');

  useLayoutEffect(() => {
    const pending = removedRef.current;
    if (!pending || pending.ids === chipIds) return;
    removedRef.current = null;
    const next = chips[Math.min(pending.index, chips.length - 1)];
    (next ? chipButtonsRef.current.get(next.id) : searchInputRef.current)?.focus();
  }, [chipIds, chips]);

  // The quick switch and the sorting: in the row, or – on a narrow bar – on top of the open panel.
  const scopeField =
    scope && scope.options.length > 0 ? (
      <div role="group" aria-label={scope.label} className={styles.segment}>
        {scope.options.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={option.id === scope.value}
            className={styles.segmentButton}
            onClick={() => scope.onChange(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
    ) : null;
  const sortField = sort ? (
    <div className={styles.sort}>
      <label htmlFor={sortId} className={styles.sortLabel}>
        {sort.label}
      </label>
      <select
        id={sortId}
        className={styles.sortSelect}
        value={sort.value}
        onChange={(event) => sort.onChange(event.currentTarget.value)}
      >
        {sort.options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  ) : null;

  const closePanel = () => {
    setOpen(false);
    toggleRef.current?.focus();
  };

  return (
    <form
      ref={barRef}
      role="search"
      aria-label={label}
      className={styles.bar}
      // Enter in the search box must not reload the page; it sends a search still waiting for its debounce.
      onSubmit={(event) => {
        event.preventDefault();
        flushSearch();
      }}
    >
      {/* #449: a bar without a panel has nowhere to move the sorting on a narrow bar, so there its row wraps instead
          (the stylesheet: the search on a line of its own, the sorting below), keeping the search usable on a phone. */}
      <div className={cx(styles.row, !panel && styles.rowNoPanel)}>
        <div className={styles.search}>
          <label htmlFor={searchId} className={hidden.visuallyHidden}>
            {search.label}
          </label>
          <Icon name="search" className={styles.searchIcon} />
          <input
            ref={searchInputRef}
            id={searchId}
            type="search"
            className={styles.searchInput}
            placeholder={search.placeholder}
            value={searchText}
            autoComplete="off"
            onChange={(event) => typeSearch(event.currentTarget.value)}
          />
        </div>

        {searchAddon ? <div className={styles.searchAddon}>{searchAddon}</div> : null}

        {narrow ? null : scopeField}

        <div className={styles.end}>
          {panel ? (
            <button
              ref={toggleRef}
              id={`${baseId}-toggle`}
              type="button"
              aria-expanded={open}
              aria-controls={panelId}
              className={cx(styles.panelButton, narrow && styles.panelButtonIcon)}
              onClick={() => setOpen(!open)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && open) {
                  event.stopPropagation();
                  setOpen(false);
                }
              }}
            >
              <SvgIcon>{filterGlyph}</SvgIcon>
              {/* Narrow: the icon alone (with its count); the name stays for assistive technology. */}
              <span className={narrow ? hidden.visuallyHidden : undefined}>{panel.buttonLabel}</span>{' '}
              {panel.activeCount > 0 ? (
                <span className={styles.count}>
                  <span aria-hidden="true">{panel.activeCount}</span>
                  <span className={hidden.visuallyHidden}>{panel.activeCountLabel(panel.activeCount)}</span>
                </span>
              ) : null}
            </button>
          ) : null}

          {narrow ? null : sortField}
        </div>
      </div>

      {panel ? (
        <div
          id={panelId}
          role="group"
          aria-labelledby={`${baseId}-toggle`}
          className={styles.panel}
          hidden={!open}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              closePanel();
            }
          }}
        >
          {/* Fields exist only while the panel is open (their state is in the URL), so a listing can load them lazily
              (React.lazy): the date fields and selects then cost nothing until the first open. */}
          {narrow && (scopeField || sortField) ? (
            <div className={styles.panelTop}>
              {scopeField}
              {sortField}
            </div>
          ) : null}
          <div className={styles.panelGrid}>{open ? <Suspense fallback={null}>{panel.children}</Suspense> : null}</div>
          {(panel.clearLabel && panel.onClear) || panel.applyLabel ? (
            <div className={styles.panelFoot}>
              {panel.clearLabel && panel.onClear ? (
                <button type="button" className={styles.quiet} onClick={panel.onClear}>
                  {panel.clearLabel}
                </button>
              ) : null}
              {panel.applyLabel ? (
                <button type="button" className={styles.primary} onClick={closePanel}>
                  {panel.applyLabel}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className={styles.summary}>
        <p role="status" aria-live="polite" aria-atomic="true" className={styles.resultCount}>
          {failed ? '' : resultCount}
        </p>
        {chips.length > 0 ? (
          // role=list: the list has no markers (CSS), which takes the list semantics away in Safari/VoiceOver.
          <ul role="list" className={styles.chips}>
            {chips.map((chip, index) => (
              <li key={chip.id}>
                <Chip
                  label={chip.label}
                  removeLabel={chip.removeLabel}
                  removeRef={(button) => {
                    if (button) chipButtonsRef.current.set(chip.id, button);
                    else chipButtonsRef.current.delete(chip.id);
                  }}
                  onRemove={() => {
                    removedRef.current = { index, ids: chipIds };
                    chip.onRemove();
                  }}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {clearAll && chips.length > 0 ? (
          <button
            type="button"
            className={styles.clearAll}
            onClick={() => {
              clearAll.onClear();
              searchInputRef.current?.focus();
            }}
          >
            {clearAll.label}
          </button>
        ) : null}
      </div>
    </form>
  );
}

/**
 * A text or date the user edits, kept locally and shown at once, and `commit`ted to the URL after `delayMs` without a
 * change (#253: one listing request per pause, not one per letter or per digit of a year typed into a date field).
 * `delayMs` 0 commits every change at once. The returned `flush` commits a waiting change now (Enter).
 *
 * The local copy also keeps the caret (DEVCR M2-3-1): react-router renders navigations in a transition, and a
 * controlled input that gets its value from a transition loses the caret. `value` replaces the draft only when it is
 * not an echo of what was committed (Back, a removed chip, "Zrušit vše"); a waiting change is then dropped.
 */
export function useDebouncedDraft(
  value: string,
  commit: (value: string) => void,
  delayMs: number,
): readonly [draft: string, change: (next: string) => void, flush: () => void] {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  // Texts committed that `value` has not shown yet, oldest first.
  const [pending, setPending] = useState<readonly string[]>([]);
  if (value !== seen) {
    setSeen(value);
    const echo = pending.indexOf(value);
    if (echo >= 0) setPending(pending.slice(echo + 1));
    else {
      setPending([]);
      setText(value);
    }
  }
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latestRef = useRef({ text, commit });
  useLayoutEffect(() => {
    latestRef.current = { text, commit };
  });
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const send = (next: string, to: (value: string) => void) => {
    setPending((all) => [...all, next]);
    to(next);
  };
  const change = (next: string) => {
    setText(next);
    if (delayMs <= 0) {
      send(next, commit);
      return;
    }
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined;
      // An outside value replaced the draft meanwhile (a chip removed, Back): that one wins.
      if (latestRef.current.text === next) send(next, latestRef.current.commit);
    }, delayMs);
  };
  const flush = () => {
    if (timerRef.current === undefined) return;
    clearTimeout(timerRef.current);
    timerRef.current = undefined;
    send(latestRef.current.text, latestRef.current.commit);
  };
  return [text, change, flush] as const;
}

export interface FilterSelectProps {
  label: string;
  options: readonly FilterOption[];
  value: string;
  onChange: (id: string) => void;
  description?: string;
  className?: string;
}

/**
 * Select field for the filter panel (Stav, Autor, Obsahuje model): the native `<select>` (the board uses it, and the
 * popover listbox of `@mish/ui/select` would add its overlay code to every listing route).
 */
export function FilterSelect({ label, options, value, onChange, description, className }: FilterSelectProps) {
  const id = useId();
  return (
    <div className={cx(field.field, className)}>
      <label htmlFor={id} className={field.label}>
        {label}
      </label>
      <select
        id={id}
        className={cx(field.control, styles.select)}
        value={value}
        aria-describedby={description ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
      {description ? (
        <p id={`${id}-hint`} className={field.description}>
          {description}
        </p>
      ) : null}
    </div>
  );
}

export interface FilterMultiSelectProps {
  /** The legend, e.g. "Autor". */
  label: string;
  options: readonly FilterOption[];
  /** Ids picked; one chip per value in the bar (#253). */
  values: readonly string[];
  /** The new list, in the order of `options` (picked values missing from `options` are kept at the end). */
  onChange: (values: string[]) => void;
  description?: string;
  className?: string;
}

/**
 * Several values of one filter with a few fixed values for the panel (#253: Stav; the filters with many values
 * are `FilterComboBox` since #283): a `fieldset` of native checkboxes. Every tick applies at once and keeps the focus on the checkbox. A long list scrolls inside the
 * field (the checkboxes are its Tab stops, so it scrolls with the keyboard too); a `<select multiple>` would need
 * Ctrl/Cmd-click and is unusable on touch.
 */
export function FilterMultiSelect({
  label,
  options,
  values,
  onChange,
  description,
  className,
}: FilterMultiSelectProps) {
  const id = useId();
  // The URL behind `values` follows in a router transition, later than the click: until it arrives the ticks show what
  // was picked (a controlled checkbox would otherwise snap back and look as if the click did nothing). Any new
  // `values` (the echo, Back, a removed chip) replaces the local copy.
  const valuesKey = values.join('\n');
  const [local, setLocal] = useState<{ from: string; values: readonly string[] } | null>(null);
  if (local && local.from !== valuesKey) setLocal(null);
  const shown = local?.values ?? values;
  const picked = new Set(shown);
  const toggle = (optionId: string, on: boolean) => {
    const next = options.map((o) => o.id).filter((o) => (o === optionId ? on : picked.has(o)));
    const unknown = shown.filter((v) => v !== optionId && !options.some((o) => o.id === v));
    const all = [...next, ...unknown];
    setLocal({ from: valuesKey, values: all });
    onChange(all);
  };
  return (
    <fieldset
      className={cx(field.field, styles.multi, className)}
      aria-describedby={description ? `${id}-hint` : undefined}
    >
      <legend className={cx(field.label, styles.multiLegend)}>
        {label}
        {shown.length > 0 ? <span className={styles.multiCount}> ({shown.length})</span> : null}
      </legend>
      <ul role="list" className={styles.multiList}>
        {options.map((option) => (
          <li key={option.id}>
            <label className={styles.multiOption}>
              <input
                type="checkbox"
                className={styles.multiCheck}
                checked={picked.has(option.id)}
                onChange={(event) => toggle(option.id, event.currentTarget.checked)}
              />
              <span>{option.label}</span>
            </label>
          </li>
        ))}
      </ul>
      {description ? (
        <p id={`${id}-hint`} className={field.description}>
          {description}
        </p>
      ) : null}
    </fieldset>
  );
}
