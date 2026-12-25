import { useEffect, useRef } from 'react';
import { useTranslation } from '@mish/i18n';
import { areaName, type ViewerArea } from './areas';
import { showOption } from './showOption';
import { useAreaListKeys } from './useAreaListKeys';
import styles from './SpecimenPanel.module.css';

export interface AreaListProps {
  areas: readonly ViewerArea[];
  selected: ViewerArea | null;
  /** An area was chosen; the selection is cleared in the row of the selection. */
  onSelect: (area: ViewerArea) => void;
}

const areaKey = (area: ViewerArea) => `${area.textureId}:${area.color}`;

/** The areas by their texture, in the order they came in. */
function byTexture(areas: readonly ViewerArea[]) {
  const groups = new Map<string, ViewerArea[]>();
  for (const area of areas) groups.set(area.textureId, [...(groups.get(area.textureId) ?? []), area]);
  return [...groups.values()];
}

/** Whether the selected option is wholly in the list's view. */
function selectedInView(list: Element): boolean {
  const option = list.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
  const view = list.getBoundingClientRect();
  return !!option && option.top >= view.top && option.bottom <= view.bottom;
}

/**
 * The keyboard (and screen reader, and no-WebGL) alternative to clicking an area on the model (#20, #39): a list that
 * stays open, with a search (#243 – a model may have dozens), under headings of the textures where the areas offered
 * come from more than one (#668). Choosing does exactly what a click on that colour does.
 */
export function AreaList({ areas, selected, onSelect }: AreaListProps) {
  const { t } = useTranslation('viewer');
  const name = (area: ViewerArea) => areaName(area, areas, t);
  const list = useAreaListKeys(areas, name, onSelect);
  const listRef = useRef<HTMLDivElement>(null);
  const selectedKey = selected ? areaKey(selected) : null;
  // Where the person left the shown list: a hidden one forgets, and they may have left the selected area. A scroll
  // counts only after their hand or their arrow keys, not where the browser moves a list that got shorter.
  const byPersonRef = useRef(false);
  const byPerson = () => {
    byPersonRef.current = true;
  };
  const keptRef = useRef<{ top: number; away: boolean } | null>(null);
  const keep = () => {
    const box = listRef.current;
    if (box?.clientHeight) keptRef.current = { top: box.scrollTop, away: !selectedInView(box) };
  };
  // Another texture or model brings other areas: a place kept for the former ones says nothing about these.
  const set = areas.map(areaKey).join();
  // An area chosen elsewhere (a click on the model, a link in the text) comes into the list's view – also when the list
  // is shown only later. Only the list scrolls, never the page.
  useEffect(() => {
    const box = listRef.current;
    byPersonRef.current = false;
    keptRef.current = null;
    if (!box) return undefined;
    const reveal = () => {
      const option = box.querySelector('[aria-selected="true"]');
      if (option) showOption(box, option);
    };
    if (selectedKey) {
      reveal();
      keep();
    }
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      byPersonRef.current = false;
      if (!box.clientHeight && keptRef.current) return;
      // Typing changes the list's height too: the option the keyboard is on stays in view, not the selected one.
      const keyboard = document.activeElement?.matches('[data-area-search]') && box.querySelector('[data-active]');
      if (keyboard) return;
      if (keptRef.current) box.scrollTop = keptRef.current.top;
      if (!keptRef.current?.away) reveal();
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [selectedKey, set]);
  if (areas.length === 0) return null;
  const listId = `${list.id}-list`;
  const headings = byTexture(areas).length > 1;

  const option = (area: ViewerArea) => {
    const index = list.options.indexOf(area);
    return (
      <div
        key={areaKey(area)}
        id={list.optionId(index)}
        role="option"
        aria-selected={areaKey(area) === selectedKey}
        data-active={index === list.current ? '' : undefined}
        className={styles.option}
        // The focus stays in the text box, where the keys work.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onSelect(area)}
      >
        <span className={styles.swatch} style={{ backgroundColor: area.color }} aria-hidden="true" />
        {name(area)}
      </div>
    );
  };

  return (
    <div className={styles.areas}>
      <label className={styles.label} htmlFor={`${list.id}-input`}>
        {t('areas.label')}
      </label>
      <input
        id={`${list.id}-input`}
        data-area-search=""
        className={styles.search}
        type="text"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={list.current >= 0 ? list.optionId(list.current) : undefined}
        placeholder={t('areas.placeholder')}
        value={list.query}
        onChange={(event) => {
          byPersonRef.current = false;
          list.search(event.target.value);
        }}
        onKeyDown={(event) => {
          byPersonRef.current = event.key === 'ArrowDown' || event.key === 'ArrowUp';
          list.onKeyDown(event);
        }}
        onKeyUp={list.onKeyUp}
      />
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={t('areas.label')}
        className={styles.list}
        data-many={list.options.length > 1 || undefined}
        tabIndex={-1}
        onScroll={() => byPersonRef.current && keep()}
        onWheel={byPerson}
        onTouchStart={byPerson}
        onPointerDown={byPerson}
        onKeyDown={byPerson}
      >
        {headings
          ? byTexture(list.options).map((group) => (
              <div key={group[0]!.textureId} role="group" aria-label={group[0]!.textureName}>
                {group[0]!.textureName ? (
                  <div className={styles.heading} aria-hidden="true">
                    {group[0]!.textureName}
                  </div>
                ) : null}
                {group.map(option)}
              </div>
            ))
          : list.options.map(option)}
      </div>
      {/* Mounted before its text changes, so screen readers announce how many areas the search found. */}
      <p className={styles.visuallyHidden} role="status">
        {list.query ? t('areas.results', { count: list.options.length }) : ''}
      </p>
      {list.options.length === 0 ? <p className={styles.note}>{t('areas.none')}</p> : null}
    </div>
  );
}
