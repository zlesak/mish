import { Suspense, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
    /** Every key; pass it to `update({ q }, { typing: true })` so typing is one history entry. */
    onChange: (value: string) => void;
  };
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
    /** Button that closes the panel, e.g. "Zobrazit 9 modelů". */
    applyLabel: string;
    clearLabel: string;
    onClear: () => void;
    /** Opened at first render (stories, a link to the open panel). */
    defaultOpen?: boolean;
  };
  sort?: { label: string; options: readonly FilterOption[]; value: string; onChange: (id: string) => void };
  /** "Nalezeno 9 kapitol" (ICU plural from the catalogue); a polite live region announces every change. */
  resultCount: string;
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
 */
export function FilterBar({ label, search, scope, panel, sort, resultCount, chips = [], clearAll }: FilterBarProps) {
  const baseId = useId();
  const panelId = `${baseId}-panel`;
  const searchId = `${baseId}-search`;
  const sortId = `${baseId}-sort`;
  const [open, setOpen] = useState(panel?.defaultOpen ?? false);
  const draft = useSearchDraft(search.value);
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

  const closePanel = () => {
    setOpen(false);
    toggleRef.current?.focus();
  };

  return (
    <form
      role="search"
      aria-label={label}
      className={styles.bar}
      // Enter in the search box must not reload the page; the URL is already up to date.
      onSubmit={(event) => event.preventDefault()}
    >
      <div className={styles.row}>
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
            value={draft.value}
            autoComplete="off"
            onChange={(event) => {
              draft.type(event.currentTarget.value);
              search.onChange(event.currentTarget.value);
            }}
          />
        </div>

        {scope && scope.options.length > 0 ? (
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
        ) : null}

        <div className={styles.end}>
          {panel ? (
            <button
              ref={toggleRef}
              id={`${baseId}-toggle`}
              type="button"
              aria-expanded={open}
              aria-controls={panelId}
              className={styles.panelButton}
              onClick={() => setOpen(!open)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && open) {
                  event.stopPropagation();
                  setOpen(false);
                }
              }}
            >
              <SvgIcon>{filterGlyph}</SvgIcon>
              {panel.buttonLabel}{' '}
              {panel.activeCount > 0 ? (
                <span className={styles.count}>
                  <span aria-hidden="true">{panel.activeCount}</span>
                  <span className={hidden.visuallyHidden}>{panel.activeCountLabel(panel.activeCount)}</span>
                </span>
              ) : null}
            </button>
          ) : null}

          {sort ? (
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
          ) : null}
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
          <div className={styles.panelGrid}>{open ? <Suspense fallback={null}>{panel.children}</Suspense> : null}</div>
          <div className={styles.panelFoot}>
            <button type="button" className={styles.quiet} onClick={panel.onClear}>
              {panel.clearLabel}
            </button>
            <button type="button" className={styles.primary} onClick={closePanel}>
              {panel.applyLabel}
            </button>
          </div>
        </div>
      ) : null}

      <div className={styles.summary}>
        <p role="status" aria-live="polite" aria-atomic="true" className={styles.resultCount}>
          {resultCount}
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
 * The text in the search box, kept locally and updated synchronously on every key (DEVCR M2-3-1). The URL behind
 * `value` may follow later: react-router renders navigations in a transition, and a controlled input that gets its
 * value from a transition loses the caret. `value` replaces the text only when it is not an echo of what was typed
 * (Back, a removed chip, "Zrušit vše").
 */
function useSearchDraft(value: string) {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  // Texts sent with onChange that the URL has not shown yet, oldest first.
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
  return {
    value: text,
    type: (next: string) => {
      setText(next);
      setPending((all) => [...all, next]);
    },
  };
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
