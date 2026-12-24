import type { ReactNode } from 'react';
import { Link } from 'react-router';
import styles from './ChapterTimeline.module.css';

export type ChapterState = 'not-started' | 'reading' | 'read';

export interface TimelineStep {
  id: string;
  name: string;
  href: string;
  onOpen: () => void;
  /** Null while the reading progress is not known: the step then says nothing about it. */
  state: ChapterState | null;
  stateText: string;
  /** The chapter the page's main action leads to. */
  current: boolean;
  /** `StatusBadge`s of the chapter. */
  badges?: ReactNode;
}

// A shape of its own for each state, so the state is not told by colour alone (WCAG 1.4.1).
const stateIcons: Record<ChapterState, ReactNode> = {
  'not-started': <circle cx="12" cy="12" r="9" />,
  reading: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" />
    </>
  ),
  read: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
};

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
      {steps.map((step, index) => (
        <li
          key={step.id}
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
          <div className={styles.text}>
            <Link className={styles.name} to={step.href} onClick={step.onOpen}>
              {step.name}
            </Link>
            {step.state ? (
              <p className={styles.state}>
                <Glyph>{stateIcons[step.state]}</Glyph>
                {step.stateText}
              </p>
            ) : null}
            {step.badges}
          </div>
        </li>
      ))}
    </ol>
  );
}
