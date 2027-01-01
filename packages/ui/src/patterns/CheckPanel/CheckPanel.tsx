import { useId, useLayoutEffect, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from 'react';
import { Button } from '../../primitives/Button/Button';
import { Icon, type IconName } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import hidden from '../../internal/a11y.module.css';
import styles from './CheckPanel.module.css';

/**
 * `error` blocks saving, `warning` does not (publishing asks about it), `ok` is a passed check, `info` only says
 * something worth knowing: it is not counted and nothing asks about it.
 */
export type CheckSeverity = 'error' | 'warning' | 'info' | 'ok';

export interface CheckItem {
  id: string;
  severity: CheckSeverity;
  /** What is wrong and how to fix it, e.g. "Úpony svalů: chybí CSV, oblasti v ní nepůjdou vybrat." */
  text: ReactNode;
  /** Link to the place to fix it, e.g. { label: "Přejít na soubor", href: "#g4" } or a handler that moves focus. */
  link?: { label: string; href?: string; onPress?: (event?: MouseEvent) => void };
  /** What sort of thing it is, in a few words, e.g. "chybějící popis obrázku"; the same words make one group. */
  kind?: string;
  /**
   * Only not filled in yet, in a word, e.g. "název": an error with it is not counted nor listed, its word stands in the
   * line of what is left and leads to `link`.
   */
  todo?: string | undefined;
  /**
   * Only waiting for something that runs, in a few words, e.g. "Soubory se nahrávají.": an error with it is not counted,
   * stays in sight as a neutral note, and its words stand in the line instead of "all is well".
   */
  waiting?: string | undefined;
  /** Stays in sight while the list is closed, e.g. that the check could not be finished. */
  keep?: boolean;
}

export interface CheckPanelProps {
  /** Heading, e.g. "Kontrola". */
  title: string;
  items: CheckItem[];
  /** Counts as one line (from the text catalogue, ICU plurals), e.g. "2 chyby brání uložení · 2 upozornění". */
  summary: (counts: { errors: number; warnings: number }) => string;
  /** Before the words of what is left, e.g. "Před uložením zbývá:". */
  remaining: string;
  /** The button that shows and hides the list, e.g. "Celý seznam"; `aria-expanded` says which it is. */
  listLabel: string;
  /** Spoken before each item, so the severity is not told by icon and colour only, e.g. { error: "Chyba:" }. */
  severityLabels: Record<Exclude<CheckSeverity, 'info'>, string> & { info?: string };
  /** Explanation under the opened list. */
  hint?: string;
  headingLevel?: 2 | 3;
  /** Anchor, e.g. for a link from the action bar. */
  id?: string;
  /** Without a frame of its own: inside a bar. */
  flat?: boolean;
}

const icon: Record<CheckSeverity, IconName> = { error: 'danger', warning: 'warning', info: 'info', ok: 'success' };
const order: Record<CheckSeverity, number> = { error: 0, warning: 1, info: 2, ok: 3 };

/** With more errors and warnings than this, the list opens with its groups closed. */
const SHORT = 5;

/** Errors and warnings of one kind, or one item without a kind; in the order of the first of each. */
function entriesOf(items: readonly CheckItem[]) {
  const entries = new Map<string, CheckItem[]>();
  for (const item of items) {
    const key = item.kind === undefined ? `item:${item.id}` : `${item.severity}:${item.kind}`;
    const entry = entries.get(key);
    if (entry) entry.push(item);
    else entries.set(key, [item]);
  }
  return [...entries];
}

/** "chybějící popis obrázku 5×"; one alone needs no number. */
const kindCount = (entry: readonly CheckItem[]) =>
  entry.length === 1 ? entry[0]!.kind! : `${entry[0]!.kind} ${entry.length}×`;

/**
 * Keeps the keyboard in the panel when what has it goes away (a finding solved, a group gone): on the same finding if
 * it is still listed, else on what stands at its place, else on the heading.
 */
function useKeptFocus() {
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const heldRef = useRef<{ element: Element; stop: string | undefined; index: number }>(null);
  const stops = () =>
    [...(sectionRef.current?.querySelectorAll<HTMLElement>('a[href], button') ?? [])].filter(
      (el) => !el.closest('[hidden]'),
    );
  const stopOf = (el: Element) => el.closest<HTMLElement>('[data-stop]')?.dataset['stop'];
  useLayoutEffect(() => {
    const was = heldRef.current;
    if (!was || was.element.isConnected) return;
    heldRef.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const all = stops();
    const same = all.find((el) => was.stop !== undefined && stopOf(el) === was.stop);
    (same ?? all[Math.min(was.index, all.length - 1)] ?? headingRef.current)?.focus();
  });
  return {
    sectionRef,
    headingRef,
    onFocus: (e: FocusEvent) => {
      heldRef.current = { element: e.target, stop: stopOf(e.target), index: stops().indexOf(e.target as HTMLElement) };
    },
    // The author went elsewhere; an element taken off the page does not get here (React is committing then).
    onBlur: (e: FocusEvent) => {
      if (e.target.isConnected) heldRef.current = null;
    },
  };
}

/** What a finding's link does, as a link (to a place of the page) or a button. */
const press = (link: NonNullable<CheckItem['link']>, label: ReactNode, className: string) =>
  link.href ? (
    <a href={link.href} onClick={link.onPress} className={className}>
      {label}
    </a>
  ) : (
    <button type="button" onClick={link.onPress} className={className}>
      {label}
    </button>
  );

/** What refused a save, for the summary by the buttons: each sentence leads to its place. */
export function FindingList({ items }: { items: readonly CheckItem[] }) {
  return (
    <ul className={styles.findings}>
      {items.map(({ id, text, link }) => (
        <li key={id}>{link ? press(link, text, styles.textButton!) : text}</li>
      ))}
    </ul>
  );
}

/**
 * The quiet "Kontrola" of the editors and of the model's form: one line with what is left to fill in, or with the counts
 * (green when all is well, red only for what is broken), and the list on demand: errors, warnings, then passed checks,
 * each with a link to the place to fix it. The line is a polite live region, so a reader hears when a result changes.
 */
export function CheckPanel({
  title,
  items,
  summary,
  remaining,
  listLabel,
  severityLabels,
  hint,
  headingLevel = 2,
  id,
  flat,
}: CheckPanelProps) {
  const headingId = useId();
  const listId = useId();
  const Heading = `h${headingLevel}` as const;
  const [asked, setAsked] = useState(false);
  // The groups closed: those there were when the list was opened. One that forms later stays open.
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const isTodo = (i: CheckItem) => i.severity === 'error' && i.todo !== undefined;
  // The first finding of a word is where the word leads.
  const todo = items.filter(isTodo).filter((i, at, all) => all.findIndex((o) => o.todo === i.todo) === at);
  const isWaiting = (i: CheckItem) => i.severity === 'error' && i.waiting !== undefined;
  const waiting = [...new Set(items.filter(isWaiting).map((i) => i.waiting!))];
  const sorted = items
    .filter((i) => !isTodo(i))
    .map((i): CheckItem => (isWaiting(i) ? { ...i, severity: 'info', keep: true } : i))
    .sort((a, b) => order[a.severity] - order[b.severity]);
  const errors = sorted.filter((i) => i.severity === 'error').length;
  const warnings = sorted.filter((i) => i.severity === 'warning').length;
  const entries = entriesOf(sorted);
  const groups = entries.filter(([, entry]) => entry.length > 1);
  const listed = sorted.some((i) => i.severity !== 'ok');
  const open = asked && listed;
  const kept = sorted.filter((i) => i.keep);
  const { sectionRef, headingRef, onFocus, onBlur } = useKeptFocus();
  if ([...closed].some((key) => !groups.some(([k]) => k === key)))
    setClosed(new Set([...closed].filter((key) => groups.some(([k]) => k === key))));
  const toggleList = () => {
    setClosed(new Set(errors + warnings > SHORT ? groups.map(([key]) => key) : []));
    setAsked(!open);
  };
  const toggleGroup = (key: string) => {
    const next = new Set(closed);
    if (!next.delete(key)) next.add(key);
    setClosed(next);
  };

  const itemOf = (item: CheckItem) => (
    <li key={item.id} data-stop={item.id} className={styles.item}>
      <Icon name={icon[item.severity]} className={cx(styles.icon, styles[item.severity])} />
      <span>
        <span className={hidden.visuallyHidden}>{severityLabels[item.severity]} </span>
        {item.text}
        {item.link ? (
          <> {press(item.link, item.link.label, (item.link.href ? styles.link : styles.textButton)!)}</>
        ) : null}
      </span>
    </li>
  );

  const groupOf = (key: string, entry: CheckItem[], index: number) => {
    const shown = !closed.has(key);
    const severity = entry[0]!.severity;
    return (
      <li key={key}>
        <div data-stop={key}>
          <button
            type="button"
            className={styles.group}
            aria-expanded={shown}
            aria-controls={`${listId}-${index}`}
            onClick={() => toggleGroup(key)}
          >
            <Icon name={icon[severity]} className={cx(styles.icon, styles[severity])} />
            <span>
              <span className={hidden.visuallyHidden}>{severityLabels[severity]} </span>
              {kindCount(entry)}
            </span>
            <span className={styles.chevron} aria-hidden="true" />
          </button>
        </div>
        <ul id={`${listId}-${index}`} className={cx(styles.list, styles.grouped)} hidden={!shown}>
          {entry.map(itemOf)}
        </ul>
      </li>
    );
  };

  return (
    <section
      ref={sectionRef}
      id={id}
      aria-labelledby={headingId}
      onFocus={onFocus}
      onBlur={onBlur}
      className={cx(styles.panel, errors ? styles.hasErrors : null, flat ? styles.flat : null)}
    >
      <div className={styles.header}>
        <Heading ref={headingRef} id={headingId} className={styles.title} tabIndex={-1}>
          {title}
        </Heading>
        <div role="status" aria-live="polite" aria-atomic="true" className={styles.summary}>
          {errors || warnings || (!todo.length && !waiting.length) ? (
            <p className={styles[errors ? 'error' : warnings ? 'warning' : 'ok']}>{summary({ errors, warnings })}</p>
          ) : (
            waiting.map((words) => <p key={words}>{words}</p>)
          )}
          {todo.length ? (
            <p>
              {remaining}{' '}
              {todo.map((item, index) => (
                <span key={item.todo} data-stop={`todo-${item.todo}`}>
                  {index ? ', ' : null}
                  {item.link ? press(item.link, item.todo!, styles.textButton!) : item.todo}
                </span>
              ))}
            </p>
          ) : null}
        </div>
        {listed ? (
          <div data-stop="toggle" className={styles.toggle}>
            <Button variant="quiet" aria-expanded={open} aria-controls={listId} onPress={toggleList}>
              {flat ? <span className={hidden.visuallyHidden}>{listLabel}</span> : listLabel}
              <span className={styles.chevron} aria-hidden="true" />
            </Button>
          </div>
        ) : null}
      </div>
      {!open && kept.length ? <ul className={styles.list}>{kept.map(itemOf)}</ul> : null}
      {listed ? (
        <ul id={listId} className={styles.list} hidden={!open}>
          {open
            ? entries.map(([key, entry], index) => (entry.length > 1 ? groupOf(key, entry, index) : itemOf(entry[0]!)))
            : null}
        </ul>
      ) : null}
      {open && hint ? <p className={styles.hint}>{hint}</p> : null}
    </section>
  );
}
