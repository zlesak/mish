import { ChevronDown, X } from 'lucide-react';
import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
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
  /** Colour shown as a small square before the name (areas); none without it. */
  swatch?: (option: T) => string;
  selected: T | null;
  /** An option was chosen; `null` = cleared with the clear button. */
  onSelect: (option: T | null) => void;
  /** Name of the clear button; without it there is none (a choice that always has a value, e.g. the texture). */
  clearLabel?: string;
  /** Name of the button that opens the list. */
  openLabel: string;
  /** Announced while searching: how many options the search found. */
  resultsText: (count: number) => string;
  /** Shown when the search finds nothing. */
  noneText: string;
}

/** Case- and diacritics-insensitive form for the search ("krcek" finds "Krček"). */
const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('cs');

/** Room kept between the open list and the bottom of the scene stage (CSS px). */
const STAGE_MARGIN = 8;
/** The list never shrinks below this (CSS px): about three options. */
const MIN_LIST = 128;

/**
 * Combobox with search of the viewer (#243, VUI: the areas and the textures look and work the same). ARIA 1.2 combobox
 * pattern with list autocomplete on native elements (no new @mish/ui singleton on the scene route): typing filters,
 * ↓/↑ move through the options (`aria-activedescendant`, the focus stays in the text box), Enter chooses, Escape
 * closes and restores the text of the selection.
 *
 * Inside the scene stage (which clips, `overflow: hidden`) the open list is as tall as the room below the box allows,
 * so its last options never end up cut off – the stage may be as short as 20rem, or the whole screen in fullscreen.
 */
export function SearchCombobox<T>({
  label,
  placeholder,
  options: allOptions,
  optionKey,
  optionName,
  swatch,
  selected,
  onSelect,
  clearLabel,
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

  /**
   * #476: the clear button goes with the selection, also when the host drops it (another model or texture); a focus it
   * had would fall to the page. Its ref's cleanup runs while it is still in the document, so the text box takes over.
   */
  const clearLostFocusRef = useRef(false);
  const clearRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return undefined;
    return () => {
      if (document.activeElement === button) clearLostFocusRef.current = true;
    };
  }, []);
  useLayoutEffect(() => {
    if (!clearLostFocusRef.current) return;
    clearLostFocusRef.current = false;
    if (!document.activeElement || document.activeElement === document.body) inputRef.current?.focus();
  });

  const selectedKey = selected ? optionKey(selected) : null;
  const options = query ? allOptions.filter((o) => fold(optionName(o)).includes(fold(query))) : allOptions;
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const current = active >= 0 && active < options.length ? active : -1;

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
        <span className={styles.comboSwatch} aria-hidden="true">
          {swatch && selected && query === null ? (
            <span className={styles.swatch} style={{ backgroundColor: swatch(selected) }} />
          ) : null}
        </span>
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
          onClick={() => (open ? undefined : show(Math.max(0, selectedIndex())))}
          onKeyDown={onKeyDown}
          onBlur={close}
        />
        {clearLabel && selected ? (
          <button
            ref={clearRef}
            type="button"
            className={styles.comboButton}
            aria-label={clearLabel}
            onClick={() => {
              close();
              onSelect(null);
              inputRef.current?.focus();
            }}
          >
            <X className={styles.padIcon} strokeWidth={1.75} aria-hidden="true" focusable="false" />
          </button>
        ) : null}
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
              {swatch ? (
                <span className={styles.swatch} style={{ backgroundColor: swatch(option) }} aria-hidden="true" />
              ) : null}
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
