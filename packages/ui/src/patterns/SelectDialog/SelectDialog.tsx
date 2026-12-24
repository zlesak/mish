import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../primitives/Button/Button';
import { Dialog } from '../../primitives/Dialog/Dialog';
import { EmptyState } from '../../primitives/EmptyState/EmptyState';
import field from '../../primitives/Field/Field.module.css';
import { cx } from '../../internal/cx';
import hidden from '../../internal/a11y.module.css';
import styles from './SelectDialog.module.css';

export interface SelectDialogItem {
  id: string;
  label: string;
  /** Second name in italics, e.g. the Latin name of a model ("Femur") or a teacher's e-mail. */
  secondary?: string;
}

export interface SelectDialogProps {
  /** Dialog title, e.g. „Vybrat model pro „Distální konec““. */
  title: string;
  closeLabel: string;
  searchLabel: string;
  items: SelectDialogItem[];
  /** Pre-selected item (the current model of the subchapter, the current owner). */
  selectedId?: string;
  /** False = the chosen id cannot be confirmed (yet). */
  canSelect?: (id: string) => boolean;
  /** Called with the chosen item when the user confirms; the dialog then closes. */
  onSelect: (id: string) => void;
  cancelLabel: string;
  confirmLabel: string;
  /** Accessible name of the list, e.g. "Modely". */
  listLabel: string;
  /** Number of shown items for the live region (ICU plural from the catalogue), e.g. (n) => `${n} modelů`. */
  resultCount: (count: number) => string;
  /**
   * `items` are a part of a longer list: how many of how many, and to narrow the search. Shown above the list and
   * said by the live region in place of `resultCount`.
   */
  note?: string | undefined;
  /** Shown when nothing matches; `action` e.g. a link to upload a model. */
  empty: { title: string; description?: string; action?: ReactNode };
  /** Note under the list, e.g. "Koncepty modelů se nenabízejí." */
  hint?: string;
  /**
   * Server-side search: called on every change of the query and `items` are shown as given. Without it the dialog
   * filters `items` itself, ignoring case and diacritics ("kost" finds "Kost holenní", "stehenni" finds "Stehenní").
   */
  onSearchChange?: (query: string) => void;
  isOpen?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
}

/** Lower case without diacritics, for matching typed text ("Stehenní" ~ "stehenni"). */
export const normalizeForSearch = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('cs');

/**
 * Dialog for choosing one item from a searchable list (a model for a subchapter, a new owner, #113; board KStavy
 * "Výběr modelu"). The items are toggle buttons (`aria-pressed`); "Vybrat" confirms, so browsing does not change
 * anything. Over the shared `Dialog` (focus trap, Escape, focus return).
 */
export function SelectDialog({
  title,
  closeLabel,
  searchLabel,
  items,
  selectedId,
  onSelect,
  canSelect,
  cancelLabel,
  confirmLabel,
  listLabel,
  resultCount,
  note,
  empty,
  hint,
  onSearchChange,
  isOpen,
  onOpenChange,
}: SelectDialogProps) {
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState(selectedId);
  const searchId = useId();
  // Opening again starts fresh: empty search (also the server's, DEVCR M2-3-3), the current item chosen. Works in the
  // controlled mode (`isOpen`); inside a DialogTrigger the state outlives closing.
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setQuery('');
      setChosen(selectedId);
    }
  }
  const searchChangeRef = useRef(onSearchChange);
  useLayoutEffect(() => {
    searchChangeRef.current = onSearchChange;
  });
  const openedRef = useRef(false);
  useEffect(() => {
    // A reopening (not the first open) tells a server search that the query is empty again.
    if (isOpen && openedRef.current) searchChangeRef.current?.('');
    if (isOpen) openedRef.current = true;
  }, [isOpen]);
  const shown = useMemo(() => {
    if (onSearchChange) return items;
    const needle = normalizeForSearch(query.trim());
    if (!needle) return items;
    return items.filter((item) => normalizeForSearch(`${item.label} ${item.secondary ?? ''}`).includes(needle));
  }, [items, query, onSearchChange]);

  return (
    <Dialog
      title={title}
      closeLabel={closeLabel}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {cancelLabel}
          </Button>
          <Button
            isDisabled={chosen === undefined || canSelect?.(chosen) === false}
            onPress={() => {
              if (chosen === undefined) return;
              onSelect(chosen);
              close();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      )}
    >
      <div className={styles.content}>
        <div className={field.field}>
          <label htmlFor={searchId} className={field.label}>
            {searchLabel}
          </label>
          <input
            id={searchId}
            type="search"
            value={query}
            // A choosing dialog starts with typing: the search field gets the focus, not the dialog (Dialog focuses
            // an autoFocus element inside it instead of itself).
            autoFocus
            autoComplete="off"
            className={cx(field.control, styles.search)}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              onSearchChange?.(event.currentTarget.value);
            }}
          />
        </div>
        <p role="status" aria-live="polite" aria-atomic="true" className={note ? styles.hint : hidden.visuallyHidden}>
          {note ?? resultCount(shown.length)}
        </p>
        {shown.length ? (
          <ul className={styles.list} aria-label={listLabel}>
            {shown.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={chosen === item.id}
                  className={styles.option}
                  onClick={() => setChosen(item.id)}
                >
                  <span className={styles.label}>{item.label}</span>
                  {item.secondary ? <i className={styles.secondary}>{item.secondary}</i> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState kind="no-result" headingLevel={3} {...empty} />
        )}
        {hint ? <p className={styles.hint}>{hint}</p> : null}
      </div>
    </Dialog>
  );
}
