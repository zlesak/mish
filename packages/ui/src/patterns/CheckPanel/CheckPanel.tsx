import { useId, type ReactNode } from 'react';
import { Icon, type IconName } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import hidden from '../../internal/a11y.module.css';
import styles from './CheckPanel.module.css';

/** `error` blocks saving, `warning` does not (publishing asks about it), `ok` is a passed check. */
export type CheckSeverity = 'error' | 'warning' | 'ok';

export interface CheckItem {
  id: string;
  severity: CheckSeverity;
  /** What is wrong and how to fix it, e.g. "Úpony svalů: chybí CSV, oblasti v ní nepůjdou vybrat." */
  text: ReactNode;
  /** Link to the place to fix it, e.g. { label: "Přejít na soubor", href: "#g4" } or a handler that moves focus. */
  link?: { label: string; href?: string; onPress?: () => void };
}

export interface CheckPanelProps {
  /** Heading, e.g. "Kontrola". */
  title: string;
  /** Short note next to the heading, e.g. "Průběžně podle nahraných souborů". */
  subtitle?: string;
  items: CheckItem[];
  /** Counts as one line (from the text catalogue, ICU plurals), e.g. "2 chyby brání uložení · 2 upozornění". */
  summary: (counts: { errors: number; warnings: number }) => string;
  /** Spoken before each item, so the severity is not told by icon and colour only, e.g. { error: "Chyba:" }. */
  severityLabels: Record<CheckSeverity, string>;
  /** Explanation under the list, e.g. "Dokud jsou tu chyby, model nejde uložit ani publikovat." */
  hint?: string;
  headingLevel?: 2 | 3;
  /** Anchor, e.g. for a link from the action bar. */
  id?: string;
}

const icon: Record<CheckSeverity, IconName> = { error: 'danger', warning: 'warning', ok: 'success' };
const order: Record<CheckSeverity, number> = { error: 0, warning: 1, ok: 2 };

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
}: CheckPanelProps) {
  const headingId = useId();
  const Heading = `h${headingLevel}` as const;
  const errors = items.filter((i) => i.severity === 'error').length;
  const warnings = items.filter((i) => i.severity === 'warning').length;
  const sorted = [...items].sort((a, b) => order[a.severity] - order[b.severity]);
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className={cx(styles.panel, errors ? styles.hasErrors : warnings ? styles.hasWarnings : null)}
    >
      <div className={styles.header}>
        <Heading id={headingId} className={styles.title}>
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
      {sorted.length ? (
        <ul className={styles.list}>
          {sorted.map((item) => (
            <li key={item.id} className={styles.item}>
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
                      <button type="button" onClick={item.link.onPress} className={styles.linkButton}>
                        {item.link.label}
                      </button>
                    )}
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {hint ? <p className={styles.hint}>{hint}</p> : null}
    </section>
  );
}
