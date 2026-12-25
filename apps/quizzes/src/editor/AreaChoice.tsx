import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from '@mish/i18n';
import { withoutInvisible } from '@mish/quiz-core';
import { Button } from '@mish/ui/button';
import { FIELD_ATTRIBUTE } from './fields';
import styles from './Editor.module.css';

export interface AreaOption {
  areaId: string;
  color: string;
  name: string;
}

/** Without case and diacritics: "krcek" finds "Krček". */
const fold = (text: string) => withoutInvisible(text.normalize('NFD').replace(/\p{M}+/gu, '')).toLocaleLowerCase('cs');

/** The chosen area comes into the list's view. Only the list scrolls, never the page. */
function revealChosen(list: HTMLElement | null) {
  const option = list?.querySelector('[aria-selected="true"]');
  if (!list || !option) return;
  const at = option.getBoundingClientRect();
  const shown = list.getBoundingClientRect();
  if (at.top < shown.top) list.scrollTop -= shown.top - at.top;
  else if (at.bottom > shown.bottom) list.scrollTop += at.bottom - shown.bottom;
}

export interface AreaChoiceProps {
  pointer: string;
  /** The areas of the chosen texture; empty while there is none to choose from. */
  areas: readonly AreaOption[];
  /** The chosen area's id, '' for none. An id that is not in `areas` marks no option. */
  value: string;
  onChange: (areaId: string) => void;
  errorMessage?: string | undefined;
  /** The scene's row says what is chosen; while there is none, the list does. */
  saidByScene: boolean;
  /** The layout: the list is moved in the page when it changes, and loses its scroll. */
  wide: boolean;
}

/**
 * The one control of a texture question's correct area: a list that stays open, with a search (the combobox pattern of
 * the viewer's list of areas). It needs no scene, so it works without WebGL; a click on the model sets the same value.
 */
export function AreaChoice({ pointer, areas, value, onChange, errorMessage, saidByScene, wide }: AreaChoiceProps) {
  const { t } = useTranslation('quiz-editor');
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const chosen = areas.find((a) => a.areaId === value);
  const matches = (area: AreaOption) => fold(area.name).includes(fold(query));
  // Another texture starts with an empty search; so does a choice made on the model that the search leaves out.
  const set = areas.map((a) => a.areaId).join('\n');
  const [seen, setSeen] = useState({ set, value });
  if (seen.set !== set || seen.value !== value) {
    setSeen({ set, value });
    setActive(-1);
    if (seen.set !== set || (chosen && !matches(chosen))) setQuery('');
  }
  const options = query ? areas.filter(matches) : areas;
  const current = active >= 0 && active < options.length ? active : -1;
  const optionId = (index: number) => `${id}-option-${index}`;

  useLayoutEffect(() => revealChosen(listRef.current), [value, set, wide]);
  // Also once a search is emptied; not while one is typed.
  const searching = query !== '';
  useLayoutEffect(() => {
    if (!searching) revealChosen(listRef.current);
  }, [searching]);

  const move = (index: number) => {
    setActive(index);
    document.getElementById(optionId(index))?.scrollIntoView?.({ block: 'nearest' });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const down = event.key === 'ArrowDown';
      if (current < 0) move(down ? 0 : options.length - 1);
      else move(down ? Math.min(options.length - 1, current + 1) : Math.max(0, current - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const option = options[current];
      if (option) onChange(option.areaId);
    } else if (event.key === 'Escape' && query) {
      event.preventDefault();
      setQuery('');
      setActive(-1);
    }
  };

  const hint = `${id}-hint`;
  const error = `${id}-error`;
  return (
    <div {...{ [FIELD_ATTRIBUTE]: pointer }} className={styles.fieldset}>
      <label htmlFor={`${id}-input`} className={styles.label}>
        {t('texture.area')}
      </label>
      {errorMessage ? (
        <p id={error} className={styles.error}>
          {errorMessage}
        </p>
      ) : null}
      <input
        ref={inputRef}
        id={`${id}-input`}
        className={styles.control}
        type="text"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        disabled={areas.length === 0}
        aria-autocomplete="list"
        aria-expanded={options.length > 0}
        aria-controls={`${id}-list`}
        aria-activedescendant={current >= 0 ? optionId(current) : undefined}
        aria-invalid={errorMessage ? true : undefined}
        aria-describedby={`${errorMessage ? error : ''} ${areas.length > 0 ? hint : ''}`.trim() || undefined}
        placeholder={t('texture.areaSearch')}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(event.target.value ? 0 : -1);
        }}
        onKeyDown={onKeyDown}
      />
      <ul
        ref={listRef}
        id={`${id}-list`}
        role="listbox"
        aria-label={t('texture.area')}
        className={styles.areaList}
        tabIndex={-1}
        hidden={options.length === 0}
      >
        {options.map((area, index) => (
          <li
            key={area.areaId}
            id={optionId(index)}
            role="option"
            aria-selected={area.areaId === value}
            data-active={index === current ? '' : undefined}
            className={styles.areaOption}
            // The focus stays in the text box, where the keys work.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onChange(area.areaId)}
          >
            <span className={styles.swatch} style={{ backgroundColor: area.color }} aria-hidden="true" />
            {area.name}
          </li>
        ))}
      </ul>
      {/* Mounted before its text changes, so screen readers announce how many areas the search found. */}
      <p className={styles.visuallyHidden} role="status">
        {query ? t('texture.areaResults', { count: options.length }) : ''}
      </p>
      {query && options.length === 0 ? <p className={styles.muted}>{t('texture.areaNone')}</p> : null}
      <p role="status" className={saidByScene ? styles.visuallyHidden : styles.modelName}>
        {chosen && !saidByScene ? t('texture.areaChosen', { name: chosen.name }) : ''}
      </p>
      {chosen ? (
        <div>
          <Button
            variant="secondary"
            onPress={() => {
              inputRef.current?.focus();
              onChange('');
            }}
          >
            {t('texture.areaClear')}
          </Button>
        </div>
      ) : null}
      {areas.length > 0 ? (
        <p id={hint} className={styles.hint}>
          {t('texture.areaHint')}
        </p>
      ) : null}
    </div>
  );
}
