import { useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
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
  link?: { label: string; href?: string; onPress?: () => void };
  /** What sort of thing it is, in a few words, e.g. "chybějící popis obrázku"; the same words make one group. */
  kind?: string;
  /** Part of what refused the last save: a refusal opens its group, as the groups of errors. */
  blocks?: boolean;
  /** Stays in sight while the list is closed, e.g. that the check could not be finished. */
  keep?: boolean;
}

/**
 * A long list closes to what it holds: more than {@link COLLAPSE_OVER} errors and warnings start as the counts, the
 * kinds and the first error. Once shown to the author it is never closed or opened by a change of the number.
 */
export interface CheckCollapse {
  /** The button that shows and hides the list, e.g. "Celý seznam"; `aria-expanded` says which it is. */
  label: string;
  /**
   * False while the check still waits for what it reads: until then the number alone decides how the panel starts,
   * unless the author has had the focus in it or pressed it.
   */
  ready: boolean;
  /** The refused saves so far: each new one opens the list and its errors. */
  refusals: number;
}

/** More errors and warnings than this start collapsed. */
export const COLLAPSE_OVER = 5;

export interface CheckPanelProps {
  /** Heading, e.g. "Kontrola". */
  title: string;
  /** Short note next to the heading, e.g. "Průběžně podle nahraných souborů". */
  subtitle?: string;
  items: CheckItem[];
  /** Counts as one line (from the text catalogue, ICU plurals), e.g. "2 chyby brání uložení · 2 upozornění". */
  summary: (counts: { errors: number; warnings: number }) => string;
  /** Spoken before each item, so the severity is not told by icon and colour only, e.g. { error: "Chyba:" }. */
  severityLabels: Record<Exclude<CheckSeverity, 'info'>, string> & { info?: string };
  /** Explanation under the list, e.g. "Dokud jsou tu chyby, model nejde uložit ani publikovat." */
  hint?: string;
  headingLevel?: 2 | 3;
  /** Anchor, e.g. for a link from the action bar. */
  id?: string;
  /** Lets a long list be closed (the editors); without it the whole list is always there. */
  collapse?: CheckCollapse;
}

const icon: Record<CheckSeverity, IconName> = { error: 'danger', warning: 'warning', info: 'info', ok: 'success' };
const order: Record<CheckSeverity, number> = { error: 0, warning: 1, info: 2, ok: 3 };

/** `flat`: the whole list as it is; `collapsed`: the summary; `grouped`: the list opened from the summary. */
type View = 'flat' | 'collapsed' | 'grouped';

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
 * What is shown of a list that may be closed. The number of findings decides only until the author has seen the panel
 * (or pressed it); from then on a change in the number leaves it as it is, except that with nothing left to fix it
 * shows its passed checks like a short one.
 */
function useCollapse(collapse: CheckCollapse | undefined, entries: [string, CheckItem[]][], count: number) {
  const [view, setView] = useState<View | null>(null);
  const [chosen, setChosen] = useState(false);
  // The groups closed: those there were when the list was opened. One that forms later stays open: nothing the author
  // is reading is taken from under them.
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const [refusals, setRefusals] = useState(collapse?.refusals ?? 0);
  const auto: View = count > COLLAPSE_OVER ? 'collapsed' : 'flat';
  const shown = view ?? auto;
  const groups = entries.filter(([, entry]) => entry.length > 1);

  // Adjusted while rendering (React's pattern for state that follows its props).
  if (collapse && view === null && collapse.ready) setView(auto);
  if (view === 'collapsed' && !chosen && count === 0) setView('flat');
  if ([...closed].some((key) => !groups.some(([k]) => k === key)))
    setClosed(new Set([...closed].filter((key) => groups.some(([k]) => k === key))));
  if (collapse && collapse.refusals !== refusals) {
    setRefusals(collapse.refusals);
    // The groups that hold nothing of what refused the save.
    const others = new Set(
      groups.filter(([, entry]) => !entry.some((i) => i.severity === 'error' || i.blocks)).map(([key]) => key),
    );
    if (shown === 'collapsed') {
      setView('grouped');
      setClosed(others);
    } else {
      setView(shown);
      setClosed(new Set([...closed].filter((key) => others.has(key))));
    }
  }

  const current: View = !collapse || count === 0 ? 'flat' : shown;
  return {
    view: current,
    /** The button is there for a long list, and stays once the list has been closed or opened from the summary. */
    toggles: collapse !== undefined && count > 0 && (count > COLLAPSE_OVER || current !== 'flat'),
    closed,
    /** The author is in the panel: from now on it stays as it is, ready or not. */
    hold() {
      setView((was) => was ?? shown);
    },
    toggle() {
      setChosen(true);
      if (current === 'collapsed') setClosed(new Set(groups.map(([key]) => key)));
      setView(current === 'collapsed' ? 'grouped' : 'collapsed');
    },
    toggleGroup(key: string) {
      const next = new Set(closed);
      if (!next.delete(key)) next.add(key);
      setClosed(next);
    },
  };
}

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

/**
 * The "Kontrola" panel of the upload and chapter editors (boards MNahrani, KEditor): errors first, then warnings,
 * then passed checks, each with a link to the place to fix it. The counts line is a polite live region, so a reader
 * hears when a check result changes; the border follows the worst severity.
 */
export function CheckPanel({
  title,
  subtitle,
  items,
  summary,
  severityLabels,
  hint,
  headingLevel = 2,
  id,
  collapse,
}: CheckPanelProps) {
  const headingId = useId();
  const Heading = `h${headingLevel}` as const;
  const errors = items.filter((i) => i.severity === 'error').length;
  const warnings = items.filter((i) => i.severity === 'warning').length;
  const sorted = [...items].sort((a, b) => order[a.severity] - order[b.severity]);
  const entries = entriesOf(sorted);
  const panel = useCollapse(collapse, entries, errors + warnings);
  const { sectionRef, headingRef, onFocus, onBlur } = useKeptFocus();
  const listId = useId();
  const collapsed = panel.view === 'collapsed';
  const kinds = entries.filter(([, entry]) => entry[0]!.kind !== undefined).map(([, entry]) => kindCount(entry));
  const firstError = sorted.find((i) => i.severity === 'error');
  const inSight = [...(firstError ? [firstError] : []), ...sorted.filter((i) => i.keep && i !== firstError)];

  const itemOf = (item: CheckItem) => (
    <li key={item.id} data-stop={item.id} className={styles.item}>
      <Icon name={icon[item.severity]} className={cx(styles.icon, styles[item.severity])} />
      <span>
        <span className={hidden.visuallyHidden}>{severityLabels[item.severity]} </span>
        {item.text}
        {item.link ? (
          <>
            {' '}
            {item.link.href ? (
              <a href={item.link.href} onClick={item.link.onPress} className={styles.link}>
                {item.link.label}
              </a>
            ) : (
              <button type="button" onClick={item.link.onPress} className={styles.textButton}>
                {item.link.label}
              </button>
            )}
          </>
        ) : null}
      </span>
    </li>
  );

  const groupOf = (key: string, entry: CheckItem[], index: number) => {
    const open = !panel.closed.has(key);
    const severity = entry[0]!.severity;
    return (
      <li key={key}>
        <div data-stop={key}>
          <button
            type="button"
            className={styles.group}
            aria-expanded={open}
            aria-controls={`${listId}-${index}`}
            onClick={() => panel.toggleGroup(key)}
          >
            <Icon name={icon[severity]} className={cx(styles.icon, styles[severity])} />
            <span>
              <span className={hidden.visuallyHidden}>{severityLabels[severity]} </span>
              {kindCount(entry)}
            </span>
            <span className={styles.chevron} aria-hidden="true" />
          </button>
        </div>
        <ul id={`${listId}-${index}`} className={cx(styles.list, styles.grouped)} hidden={!open}>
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
      onFocus={(e) => {
        panel.hold();
        onFocus(e);
      }}
      // A press as well: a browser need not give a pressed button the focus (Safari).
      onClick={panel.hold}
      onBlur={onBlur}
      className={cx(styles.panel, errors ? styles.hasErrors : warnings ? styles.hasWarnings : null)}
    >
      <div className={styles.header}>
        <Heading ref={headingRef} id={headingId} className={styles.title} tabIndex={-1}>
          {title}
        </Heading>
        {subtitle ? <span className={styles.subtitle}>{subtitle}</span> : null}
      </div>
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={cx(styles.summary, styles[errors ? 'error' : warnings ? 'warning' : 'ok'])}
      >
        {summary({ errors, warnings })}
      </p>
      {panel.toggles ? (
        <div data-stop="toggle">
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={!collapsed}
            aria-controls={listId}
            onClick={panel.toggle}
          >
            {collapse!.label}
            <span className={styles.chevron} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {collapsed ? (
        <>
          {kinds.length ? <p className={styles.kinds}>{kinds.join(', ')}</p> : null}
          {inSight.length ? <ul className={styles.list}>{inSight.map(itemOf)}</ul> : null}
        </>
      ) : null}
      {sorted.length ? (
        <ul id={listId} className={styles.list} hidden={collapsed}>
          {collapsed
            ? null
            : panel.view === 'grouped'
              ? entries.map(([key, entry], index) =>
                  entry.length > 1 ? groupOf(key, entry, index) : itemOf(entry[0]!),
                )
              : sorted.map(itemOf)}
        </ul>
      ) : null}
      {hint ? <p className={styles.hint}>{hint}</p> : null}
    </section>
  );
}
