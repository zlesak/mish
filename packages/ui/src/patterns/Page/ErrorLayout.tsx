import type { ComponentType, ReactNode } from 'react';
import {
  Hourglass,
  KeyRound,
  Lock,
  LogIn,
  Puzzle,
  SearchX,
  ServerCrash,
  ShieldAlert,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import { useHeadingFocusWhen } from './useHeadingFocusWhen';
import styles from './ErrorLayout.module.css';

const icons = {
  'not-found': SearchX,
  unavailable: Lock,
  forbidden: ShieldAlert,
  'sign-in': LogIn,
  'sign-in-down': KeyRound,
  server: ServerCrash,
  part: Puzzle,
  offline: WifiOff,
  busy: Hourglass,
  failed: TriangleAlert,
};

/** What a whole-page state is about; it only chooses the icon. */
export type PageStateKind = keyof typeof icons;

export interface ErrorLayoutProps {
  kind: PageStateKind;
  /** The page's h1. */
  heading: ReactNode;
  /** The sentence under the heading. */
  text: ReactNode;
  /** Read out as an alert: a failure that nothing moves the focus to. */
  alert?: boolean | undefined;
  /** More about it, between the sentence and the ways out. */
  children?: ReactNode;
  /** The ways out, the main one first. */
  actions?: ReactNode;
  /** The strip under the card: the code of the fault (`FaultReference`). */
  reference?: ReactNode;
}

/**
 * A page that says something is wrong or cannot be shown (#667, #756, #993): a centred card with a picture beside the
 * heading, the sentence and the ways out, the same in the shell and in the remotes. `data-error-view` marks it: the
 * shell's "Rozumím" then goes to the heading.
 */
export function ErrorLayout({ kind, heading, text, alert, children, actions, reference }: ErrorLayoutProps) {
  const Picture = icons[kind];
  return (
    <div className={styles.stage} data-error-view={kind}>
      <div className={styles.card}>
        <div className={styles.top}>
          <span className={styles.picture} aria-hidden="true">
            <Picture className={styles.icon} strokeWidth={1.5} focusable="false" />
          </span>
          <div className={styles.body}>
            {heading}
            <p className={styles.text} role={alert ? 'alert' : undefined}>
              {text}
            </p>
            {children}
            {actions ? <div className={styles.actions}>{actions}</div> : null}
          </div>
        </div>
        {reference}
      </div>
    </div>
  );
}

/** The part of the page template (`RemotePageProps`) a state page needs. */
export type StatePageTemplate = ComponentType<{
  title: string;
  sceneContent?: (heading: ReactNode) => ReactNode;
}>;

export interface StatePageProps extends Omit<ErrorLayoutProps, 'heading'> {
  Page: StatePageTemplate;
  /** The h1 and the document title. */
  title: string;
  /** Puts the focus on the h1 (useHeadingFocusWhen): for a state without a retry, which has its own focus rules. */
  focusHeading?: boolean | undefined;
}

/** A whole page in the state: the page template with the card in the place of its heading and content. */
export function StatePage({ Page, title, focusHeading = false, ...layout }: StatePageProps) {
  useHeadingFocusWhen(focusHeading, title);
  return <Page title={title} sceneContent={(heading) => <ErrorLayout heading={heading} {...layout} />} />;
}

/** The picture for a request that failed. */
export function failureKind(error: unknown): PageStateKind {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline';
  const status = (error as { status?: unknown } | null | undefined)?.status;
  if (status === 403) return 'forbidden';
  if (status === 429 || status === 503) return 'busy';
  return typeof status === 'number' && status >= 500 ? 'server' : 'failed';
}
