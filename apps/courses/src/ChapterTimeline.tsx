import type { LiHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router';
import { ReadingIcon, type ReadingState } from '@mish/course-context/reading';
import styles from './ChapterTimeline.module.css';

export interface TimelineStep {
  id: string;
  name: string;
  /** Without it the name is not a link. */
  href?: string;
  onOpen?: () => void;
  /** Null or left out while the reading progress is not known: the step then says nothing about it. */
  state?: ReadingState | null;
  stateText?: string;
  /** The chapter the page's main action leads to. */
  current?: boolean;
  /** `StatusBadge`s of the chapter. */
  badges?: ReactNode;
  /** Controls of the step, beside its name; under it where there is no room. */
  actions?: ReactNode;
  /** What makes the whole step draggable and movable by keys. */
  item?: LiHTMLAttributes<HTMLLIElement> & { 'data-dragging'?: '' | undefined; 'data-over'?: '' | undefined };
}

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

/** The chapters of a course in their order, on a line: the number (a tick once read), the name and the state. */
export function ChapterTimeline({ label, steps }: { label: string; steps: readonly TimelineStep[] }) {
  return (
    // The role is stated: without bullets WebKit no longer reads an `ol` as a list.
    <ol className={styles.timeline} role="list" aria-label={label}>
      {steps.map((step, index) => {
        const text = (
          <div className={styles.text}>
            {step.href === undefined ? (
              <p className={styles.name}>{step.name}</p>
            ) : (
              <Link className={styles.name} to={step.href} onClick={step.onOpen}>
                {step.name}
              </Link>
            )}
            {step.state ? (
              <p className={styles.state}>
                <ReadingIcon state={step.state} />
                {step.stateText}
              </p>
            ) : null}
            {step.badges}
          </div>
        );
        return (
          <li
            key={step.id}
            {...step.item}
            className={styles.step}
            data-state={step.state ?? undefined}
            aria-current={step.current ? 'step' : undefined}
          >
            <span className={styles.marker} aria-hidden="true">
              {step.state === 'read' ? (
                <Glyph>
                  <path d="m5 12 5 5 9-10" />
                </Glyph>
              ) : (
                index + 1
              )}
            </span>
            {step.actions ? (
              <div className={styles.row}>
                {text}
                <div className={styles.actions}>{step.actions}</div>
              </div>
            ) : (
              text
            )}
          </li>
        );
      })}
    </ol>
  );
}
