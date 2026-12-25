import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { foldSearch as fold } from './foldSearch';
import { placeTopLayer, topLayerSupported } from './topLayer';
import styles from './ModelViewer.module.css';

export interface SearchComboboxProps<T> {
  /** Visible label of the text box (also the listbox's name). */
  label: string;
  placeholder: string;
  options: readonly T[];
  /** Stable key of an option; the selection is matched by it. */
  optionKey: (option: T) => string;
  /** The option's text: shown, searched and its accessible name. */
  optionName: (option: T) => string;
  selected: T | null;
  onSelect: (option: T) => void;
  /** Name of the button that opens the list. */
  openLabel: string;
  /** Announced while searching: how many options the search found. */
  resultsText: (count: number) => string;
  /** Shown when the search finds nothing. */
  noneText: string;
}

/** The open list lies in the top layer, out of the stage that clips. */
const topLayer = { popover: 'manual' } as const;
/** Room kept between the open list and the bottom of the scene stage (CSS px). */
const STAGE_MARGIN = 8;
/** The list never shrinks below this (CSS px): about three options. */
const MIN_LIST = 128;

/**
 * Combobox with search of the viewer's textures (#243, VUI). ARIA 1.2 combobox pattern with list autocomplete on
 * native elements (no new @mish/ui singleton on the scene route): typing filters, ↓/↑ move through the options
 * (`aria-activedescendant`, the focus stays in the text box), Enter chooses, Escape closes and restores the text of the
 * selection. A click into the box marks the name, so typing replaces it.
 *
 * The open list lies in the top layer where the browser has one, so neither the panel nor the stage (both clip) cut it
 * off, and it opens upwards where there is no room below (a phone); elsewhere it is as tall as the room below the box
 * in the stage allows.
 */
export function SearchCombobox<T>({
  label,
  placeholder,
  options: allOptions,
  optionKey,
  optionName,
  selected,
  onSelect,
  openLabel,
  resultsText,
  noneText,
}: SearchComboboxProps<T>) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const comboRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  /** What the user typed; `null` = not searching, the text box shows the selected option. */
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  /** Height the open list may take inside the stage; `null` = not in a stage (its own 16rem cap only). */
  const [room, setRoom] = useState<number | null>(null);

  const selectedKey = selected ? optionKey(selected) : null;
  const options = query ? allOptions.filter((o) => fold(optionName(o)).includes(fold(query))) : allOptions;
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const current = active >= 0 && active < options.length ? active : -1;

  const shown = open && allOptions.length > 0;
  useEffect(() => {
    const list = listRef.current;
    const box = comboRef.current;
    if (!shown || !list || !box || !topLayerSupported()) return undefined;
    return placeTopLayer(list, box);
  }, [shown, query]);

  const measure = () => {
    const stage = comboRef.current?.closest('[data-tip-bounds]')?.getBoundingClientRect();
    const box = comboRef.current?.getBoundingClientRect();
    setRoom(stage && box ? Math.max(MIN_LIST, Math.floor(stage.bottom - box.bottom - STAGE_MARGIN)) : null);
  };
  const show = (index: number) => {
    if (!open) measure();
    setOpen(true);
    setActive(index);
    listRef.current?.querySelector(`#${CSS.escape(optionId(index))}`)?.scrollIntoView?.({ block: 'nearest' });
  };
  const close = () => {
    setOpen(false);
    setQuery(null);
    setActive(-1);
  };
  const choose = (option: T) => {
    close();
    onSelect(option);
  };
  const selectedIndex = () => options.findIndex((o) => optionKey(o) === selectedKey);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        if (!open || event.altKey) show(Math.max(0, current >= 0 ? current : selectedIndex()));
        else show(Math.min(options.length - 1, current + 1));
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        if (!open) show(selectedIndex() >= 0 ? selectedIndex() : options.length - 1);
        else show(Math.max(0, current - 1));
        break;
      }
      case 'Enter': {
        const option = open && current >= 0 ? options[current] : undefined;
        if (option !== undefined) {
          event.preventDefault();
          choose(option);
        }
        break;
      }
      case 'Escape': {
        if (open || query !== null) {
          event.preventDefault();
          close();
        }
        break;
      }
      default:
    }
  };

  return (
    <div className={styles.picker}>
      <label className={styles.label} htmlFor={`${id}-input`}>
        {label}
      </label>
      <div ref={comboRef} className={styles.combo}>
        <input
          ref={inputRef}
          id={`${id}-input`}
          className={styles.comboInput}
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && current >= 0 ? optionId(current) : undefined}
          placeholder={placeholder}
          value={query ?? (selected ? optionName(selected) : '')}
          onChange={(event) => {
            if (!open) measure();
            setQuery(event.target.value);
            setOpen(true);
            setActive(event.target.value ? 0 : -1);
          }}
          onClick={(event) => {
            if (open) return;
            show(Math.max(0, selectedIndex()));
            event.currentTarget.select();
          }}
          onKeyDown={onKeyDown}
          onBlur={close}
        />
        <button
          type="button"
          className={styles.comboButton}
          tabIndex={-1}
          aria-label={openLabel}
          aria-controls={listId}
          aria-expanded={open}
          // Keeps the focus in the text box, where the keys work.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (open) close();
            else {
              inputRef.current?.focus();
              show(Math.max(0, selectedIndex()));
            }
          }}
        >
          <ChevronDown className={styles.padIcon} strokeWidth={1.75} aria-hidden="true" focusable="false" />
        </button>
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label}
          className={styles.comboList}
          style={room === null ? undefined : ({ '--combo-room': `${room}px` } as CSSProperties)}
          {...(topLayerSupported() ? topLayer : {})}
          hidden={!open || options.length === 0}
        >
          {options.map((option, index) => (
            <li
              key={optionKey(option)}
              id={optionId(index)}
              role="option"
              aria-selected={optionKey(option) === selectedKey}
              data-active={index === current ? '' : undefined}
              className={styles.comboOption}
              // Chosen on mousedown's click without moving the focus out of the text box.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(option)}
            >
              {optionName(option)}
            </li>
          ))}
        </ul>
      </div>
      {/* Mounted before its text changes, so screen readers announce how many options the search found. */}
      <p className={styles.visuallyHidden} role="status">
        {open && query ? resultsText(options.length) : ''}
      </p>
      {open && options.length === 0 ? <p className={styles.comboEmpty}>{noneText}</p> : null}
    </div>
  );
}
