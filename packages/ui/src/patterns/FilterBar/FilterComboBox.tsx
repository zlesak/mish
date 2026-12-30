import { useContext, useEffect, useId, useRef, useState, type ContextType, type RefObject } from 'react';
import {
  Button,
  ComboBox,
  ComboBoxStateContext,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Text,
  type Key,
} from 'react-aria-components';
import { Icon } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import { normalizeText } from '../../internal/normalize';
import hidden from '../../internal/a11y.module.css';
import field from '../../primitives/Field/Field.module.css';
import select from '../../primitives/Select/Select.module.css';
import styles from './FilterComboBox.module.css';
import type { FilterOption } from './FilterBar';

type ComboState = NonNullable<ContextType<typeof ComboBoxStateContext>>;

/** Hands the combobox state to its owner: a pick closes the list, a click on the focused box opens it. */
function StateHandle({ stateRef }: { stateRef: RefObject<ComboState | null> }) {
  const state = useContext(ComboBoxStateContext);
  useEffect(() => {
    stateRef.current = state;
  }, [state, stateRef]);
  return null;
}

export interface FilterComboBoxProps {
  /** The label, e.g. "Autor". */
  label: string;
  /** What can be picked. With `onSearch` these are the server's answer to the typed text. */
  options: readonly FilterOption[];
  /** Ids picked; one chip per value in the bar. Values missing from `options` (a shared link) stay and can be removed. */
  values: readonly string[];
  onChange: (values: string[]) => void;
  /** "Hledat…". */
  placeholder: string;
  /** "Nic nenalezeno": the list when no option matches. */
  emptyLabel: string;
  /** Shown in the box instead of the placeholder while something is picked, and spoken after a change, e.g. (n) => `Vybráno: ${n}`. */
  selectedCount: (count: number) => string;
  /**
   * The options come from the server: called on every change of the typed text (the caller debounces and asks); the
   * list is the answer, with a text also the options seen before. The server must search in the labels, ignoring case
   * and diacritics, and list them by name ascending: the list is filtered and ordered by the same rule here, so that it
   * narrows before the answer (#910).
   */
  onSearch?: (text: string) => void;
  /**
   * The typed text is not answered yet (the pause before the request, or the request): while nothing matches,
   * `loadingLabel` is shown and said instead of `emptyLabel`.
   */
  isLoading?: boolean;
  /** "Hledám…". */
  loadingLabel?: string;
  /**
   * `options` are a part of the server's list: how many of how many, and to narrow the search. Shown under the open
   * list and said once it opens or changes.
   */
  note?: string | undefined;
  description?: string;
  className?: string;
}

/**
 * Several values of one filter with many possible values (#283: Autor, Obsahuje model, Kvíz, Kapitola, Student): a
 * combobox you type into and a list filtered as you type (ignoring case and diacritics, like the search in titles).
 * Not picked options come first, the picked ones (with a check) after them. The picked values are shown by the chips of
 * the filter bar under the panel, not here, so the field keeps its height whatever the number of options or picks. Keys:
 * arrows and Enter pick or unpick, Escape closes the list. React Aria announces the number of options found. It loads on demand with the panel's fields (React.lazy), so it stays out of a listing's first
 * load: the shared chunk with React Aria's ComboBox and Popover is about 20 kB gzip (measured 3. 12. 2026).
 */
export function FilterComboBox({
  label,
  options,
  values,
  onChange,
  placeholder,
  emptyLabel,
  selectedCount,
  onSearch,
  isLoading = false,
  loadingLabel,
  note,
  description,
  className,
}: FilterComboBoxProps) {
  const id = useId();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const stateRef = useRef<ComboState | null>(null);
  // Labels seen so far: a picked option keeps its name when the server's next answer does not contain it any more.
  const [known] = useState(() => new Map<string, string>());
  for (const option of options) known.set(option.id, option.label);
  // The URL behind `values` follows in a router transition, later than the pick: until it arrives the list shows what
  // was picked. Any new `values` (the echo, Back, a removed chip) replaces the local copy.
  const valuesKey = values.join('\n');
  const [local, setLocal] = useState<{ from: string; values: readonly string[] } | null>(null);
  if (local && local.from !== valuesKey) setLocal(null);
  const shown = local?.values ?? values;

  const apply = (next: string[]) => {
    setLocal({ from: valuesKey, values: next });
    onChange(next);
  };
  const toggle = (optionId: string) =>
    apply(shown.includes(optionId) ? shown.filter((v) => v !== optionId) : [...shown, optionId]);
  const search = (next: string) => {
    setText(next);
    onSearch?.(next);
  };

  const needle = normalizeText(text);
  // The server list without a text, as last answered (its ids, each with the note): shown while a cleared text is on
  // the way, when `options` and `note` are still those of an older answer.
  const [unsearched] = useState(() => new Map<string, string | undefined>());
  if (!needle && !isLoading) {
    unsearched.clear();
    for (const option of options) unsearched.set(option.id, note);
  }
  const partNote = !needle && isLoading && unsearched.size ? unsearched.values().next().value : note;
  // Without a text that list alone; otherwise what was loaded before stays beside the answer (`known` holds both).
  const ids =
    !needle && (!isLoading || unsearched.size)
      ? unsearched.keys()
      : new Set([...options.map((o) => o.id), ...known.keys()]);
  const source = onSearch ? Array.from(ids, (knownId) => ({ id: knownId, label: known.get(knownId)! })) : options;
  const visible = source.filter((o) => normalizeText(o.label).includes(needle));
  // By name as the server lists it: the same folded text, compared by code, not by a locale.
  if (onSearch)
    visible.sort((a, b) => {
      const [x, y] = [normalizeText(a.label), normalizeText(b.label)];
      return x < y ? -1 : x > y ? 1 : 0;
    });
  // Not picked first, picked after them (each group in its own order).
  const ordered = [...visible.filter((o) => !shown.includes(o.id)), ...visible.filter((o) => shown.includes(o.id))];
  // #910: while the list is open and neither the text nor the picks change, a row keeps its place and what an answer
  // adds goes below: a row under the pointer does not turn into another one.
  const [kept] = useState(() => new Map<string, string[]>());
  const view = `${text}\n${shown.join()}`;
  const before = open ? kept.get(view) : undefined;
  if (before) {
    const place = (o: FilterOption) => before.indexOf(o.id) + 1 || before.length + 1;
    ordered.sort((a, b) => place(a) - place(b));
  }
  kept.clear();
  if (open)
    kept.set(
      view,
      ordered.map((o) => o.id),
    );

  return (
    <div className={cx(field.field, styles.combo, className)}>
      <ComboBox
        className={field.field}
        aria-describedby={description ? `${id}-hint` : undefined}
        items={ordered}
        inputValue={text}
        onInputChange={search}
        selectedKey={null}
        onSelectionChange={(key: Key | null) => {
          if (key === null) return;
          toggle(String(key));
          search('');
          stateRef.current?.close();
        }}
        menuTrigger="focus"
        onOpenChange={setOpen}
        allowsEmptyCollection
        formValue="key"
      >
        <StateHandle stateRef={stateRef} />
        <Label className={field.label}>{label}</Label>
        <div className={styles.inputBox}>
          <Input
            className={cx(field.control, styles.input)}
            placeholder={shown.length > 0 ? selectedCount(shown.length) : placeholder}
            autoComplete="off"
            // The list opens on focus; a click into the box that is already focused (after a pick) opens it again.
            onClick={() => stateRef.current?.open(null, 'manual')}
          />
          <Button className={styles.toggle} aria-hidden="true" excludeFromTabOrder>
            <span className={select.chevron} aria-hidden="true" />
          </Button>
        </div>
        <Popover className={cx(select.popover, styles.popover, partNote && styles.partial)}>
          <ListBox
            items={ordered}
            className={select.listbox}
            renderEmptyState={() => (
              <p className={styles.empty}>{isLoading && loadingLabel ? loadingLabel : emptyLabel}</p>
            )}
          >
            {(option) => (
              <ListBoxItem id={option.id} textValue={option.label} className={select.option}>
                <span className={styles.label}>{option.label}</span>
                {shown.includes(option.id) ? <Icon name="success" /> : null}
              </ListBoxItem>
            )}
          </ListBox>
          {partNote ? <p className={styles.note}>{partNote}</p> : null}
        </Popover>
      </ComboBox>
      <span role="status" aria-live="polite" className={hidden.visuallyHidden}>
        {shown.length > 0 ? selectedCount(shown.length) : ''}
      </span>
      {/* The open list hides the rest of the page from a screen reader, except what is marked as its top layer. Only the
          server's options can be a part of a list. */}
      {onSearch ? (
        <span role="status" aria-live="polite" className={hidden.visuallyHidden} data-react-aria-top-layer="true">
          {open ? (isLoading && !ordered.length ? loadingLabel : partNote) : ''}
        </span>
      ) : null}
      {description ? (
        <Text id={`${id}-hint`} className={field.description}>
          {description}
        </Text>
      ) : null}
    </div>
  );
}
