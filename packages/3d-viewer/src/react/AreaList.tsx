import { ChevronDown, X } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from '@mish/i18n';
import { areaText, visibleAreas, type AreaLabels, type ViewerArea } from './areas';
import styles from './ModelViewer.module.css';

export interface AreaListProps {
  areas: readonly ViewerArea[];
  selected: ViewerArea | null;
  /** An area was chosen; `null` = the user cleared the selection ("Zrušit výběr oblasti"). */
  onSelect: (area: ViewerArea | null) => void;
  /** `letters`: options show and are named "Oblast C" only, never by `label` (#41). */
  areaLabels?: AreaLabels;
}

const sameArea = (a: ViewerArea | null, b: ViewerArea) => !!a && a.textureId === b.textureId && a.color === b.color;

/** Case- and diacritics-insensitive form for the search ("krcek" finds "Krček"). */
const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('cs');

/**
 * The keyboard (and screen reader, and no-WebGL) alternative to clicking an area on the model (#20, #39): a combobox
 * with search over the areas of the shown texture (#243 – a model may have dozens, a row of buttons did not scale).
 * ARIA 1.2 combobox pattern with list autocomplete on native elements (no new @mish/ui singleton on the scene route):
 * typing filters, ↓/↑ move through the options (`aria-activedescendant`, the focus stays in the text box), Enter
 * chooses, Escape closes and restores the text of the selection. Choosing does exactly what a click on that colour
 * does; the clear button is the only way to deselect.
 */
export function AreaList({ areas: allAreas, selected, onSelect, areaLabels = 'names' }: AreaListProps) {
  const { t } = useTranslation('viewer');
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  /** What the user typed; `null` = not searching, the text box shows the selected area. */
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const areas = visibleAreas(allAreas, areaLabels);
  if (areas.length === 0) return null;

  const name = (area: ViewerArea) =>
    areaLabels === 'letters' ? t('areas.letterLabel', { letter: area.letter }) : areaText(area, 'names');
  const options = query ? areas.filter((area) => fold(name(area)).includes(fold(query))) : areas;
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const current = active >= 0 && active < options.length ? active : -1;

  const show = (index: number) => {
    setOpen(true);
    setActive(index);
    listRef.current?.querySelector(`#${CSS.escape(optionId(index))}`)?.scrollIntoView?.({ block: 'nearest' });
  };
  const close = () => {
    setOpen(false);
    setQuery(null);
    setActive(-1);
  };
  const choose = (area: ViewerArea) => {
    close();
    onSelect(area);
  };
  const selectedIndex = () => options.findIndex((area) => sameArea(selected, area));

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
        const area = open && current >= 0 ? options[current] : undefined;
        if (area) {
          event.preventDefault();
          choose(area);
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
    <div className={styles.areas}>
      <label className={styles.label} htmlFor={`${id}-input`}>
        {t('areas.label')}
      </label>
      <div className={styles.combo}>
        <span className={styles.comboSwatch} aria-hidden="true">
          {selected && query === null ? (
            <span className={styles.swatch} style={{ backgroundColor: selected.color }} />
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
          placeholder={t('areas.placeholder')}
          value={query ?? (selected ? name(selected) : '')}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
            setActive(event.target.value ? 0 : -1);
          }}
          onClick={() => (open ? undefined : show(Math.max(0, selectedIndex())))}
          onKeyDown={onKeyDown}
          onBlur={close}
        />
        {selected ? (
          <button
            type="button"
            className={styles.comboButton}
            aria-label={t('areas.clear')}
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
          aria-label={t('areas.open')}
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
          aria-label={t('areas.label')}
          className={styles.comboList}
          hidden={!open || options.length === 0}
        >
          {options.map((area, index) => (
            <li
              key={`${area.textureId}:${area.color}`}
              id={optionId(index)}
              role="option"
              aria-selected={sameArea(selected, area)}
              data-active={index === current ? '' : undefined}
              className={styles.comboOption}
              // Chosen on mousedown's click without moving the focus out of the text box.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(area)}
            >
              <span className={styles.swatch} style={{ backgroundColor: area.color }} aria-hidden="true" />
              {name(area)}
            </li>
          ))}
        </ul>
      </div>
      {/* Mounted before its text changes, so screen readers announce how many areas the search found. */}
      <p className={styles.visuallyHidden} role="status">
        {open && query ? t('areas.results', { count: options.length }) : ''}
      </p>
      {open && options.length === 0 ? <p className={styles.comboEmpty}>{t('areas.none')}</p> : null}
    </div>
  );
}
