import { useEffect, useState, type ReactNode } from 'react';
import { loadErrorCard, type FaultLabels, type PageStateKind } from '@mish/ui/page';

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
  /** The failed request: its code stands under the card, when the administrator can find it. */
  error?: unknown;
  /** The code the application made and reported for a fault without a request of its own. */
  code?: string | undefined;
  /** The code's texts, for the crash page, which has no catalogue; `common` otherwise. */
  labels?: FaultLabels | undefined;
}

type Card = Awaited<ReturnType<typeof loadErrorCard>>;
let card: Card | undefined;
const load = () => loadErrorCard().then((loaded) => (card = loaded));
/** Without its chunk the page stays as plain text with its ways out; the next state asks for it again. */
const plain = () => undefined;
// Fetched ahead, well after the first load of a route: an outage or a lost connection then finds it here.
if (typeof window !== 'undefined') setTimeout(() => void load().catch(plain), 5000);

/**
 * A page that says something is wrong or cannot be shown (#667, #756, #993): a centred card with a picture beside the
 * heading, the sentence and the ways out, the same in the shell and in the remotes. `data-error-view` marks it: the
 * shell's "Rozumím" then goes to the heading. The words are there at once; the looks come with `ErrorCard`, into the
 * same elements, so the heading keeps the focus.
 */
export function ErrorLayout({ kind, heading, text, alert, children, actions, error, code, labels }: ErrorLayoutProps) {
  const [loaded, setLoaded] = useState(card);
  useEffect(() => {
    if (loaded) return;
    // A page left before its card arrives takes nothing from it.
    let left = false;
    void load().then((arrived) => {
      if (!left) setLoaded(arrived);
    }, plain);
    return () => {
      left = true;
    };
  }, [loaded]);
  const styles = loaded?.styles;
  const Picture = loaded?.icons[kind];
  const fault = labels && loaded?.faultOf(error, code);
  return (
    <div className={styles?.['stage']} data-error-view={kind}>
      <div className={styles?.['card']}>
        <div className={styles?.['top']}>
          {Picture ? (
            <span className={styles?.['picture']} aria-hidden="true">
              <Picture className={styles?.['icon']} strokeWidth={1.5} focusable="false" />
            </span>
          ) : null}
          <div className={styles?.['body']}>
            {heading}
            <p className={styles?.['text']} role={alert ? 'alert' : undefined}>
              {text}
            </p>
            {children}
            {actions ? <div className={styles?.['actions']}>{actions}</div> : null}
          </div>
        </div>
        {loaded &&
          (labels ? (
            fault && <loaded.FaultStrip fault={fault} labels={labels} />
          ) : (
            <loaded.FaultReference error={error} code={code} />
          ))}
      </div>
    </div>
  );
}
