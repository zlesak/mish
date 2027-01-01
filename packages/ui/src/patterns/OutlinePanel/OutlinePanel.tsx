import { useSyncExternalStore, type ReactNode } from 'react';
import type { LazyDialog } from '../LazySection/LazyDialog';
import styles from './OutlinePanel.module.css';

/** Narrower than this, the outline is a panel one press away (the same width as in OutlinePanel.module.css). */
const NARROW = '(width < 64rem)';

const query = () => (typeof window === 'undefined' ? undefined : window.matchMedia?.(NARROW));

function subscribe(onChange: () => void) {
  const list = query();
  list?.addEventListener('change', onChange);
  return () => list?.removeEventListener('change', onChange);
}

export const useNarrowOutline = () => useSyncExternalStore(subscribe, () => query()?.matches ?? false);

export interface OutlinePanelProps {
  /** Name of the outline: its heading, and the panel's title in a narrow window. */
  title: string;
  /** What the button of a narrow window says: where the reader is. */
  summary: ReactNode;
  closeLabel: string;
  /** Narrow windows only: whether the panel is open. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What stands above the outline at every width, never in the panel. */
  head?: ReactNode;
  children: ReactNode;
  /**
   * `LazyDialog` of `@mish/ui/notification`, from the caller: imported here it would split that entry's code into more
   * files, which every listing loads.
   */
  dialog: typeof LazyDialog;
}

/**
 * The outline of an editor: a column beside what is written, always in sight in a wide window, and a panel one press away
 * in a narrow one (the focus goes in and comes back to the button).
 */
export function OutlinePanel(props: OutlinePanelProps) {
  const { title, summary, closeLabel, open, onOpenChange, head, children, dialog: Dialog } = props;
  const narrow = useNarrowOutline();
  return (
    <div className={styles.outline}>
      {head}
      {narrow ? (
        <>
          <button
            type="button"
            className={styles.toggle}
            aria-haspopup="dialog"
            aria-expanded={open}
            data-outline-toggle=""
            onClick={(event) => {
              // WebKit does not focus a clicked button: the panel would give the focus back to the page.
              event.currentTarget.focus();
              onOpenChange(true);
            }}
          >
            <span className={styles.sign} aria-hidden="true" />
            <span className={styles.summary}>{summary}</span>
          </button>
          <Dialog title={title} closeLabel={closeLabel} placement="sheet" isOpen={open} onOpenChange={onOpenChange}>
            <div className={styles.panel}>{children}</div>
          </Dialog>
        </>
      ) : (
        <>
          <h2 className={styles.title}>{title}</h2>
          {children}
        </>
      )}
    </div>
  );
}
