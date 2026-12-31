import {
  Component,
  Suspense,
  useEffect,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '@mish/i18n';
import type { FAILURE_EVENT, FailureDetail } from '@mish/rum/failure';
import { Notification } from '../../primitives/Notification/Notification';
import { hasLoadFailed, LoadFailure } from './lazyRetry';
import styles from './LazySection.module.css';

// Typed by @mish/rum, not imported: the module's code would come with every editor for one constant.
const failureEvent: typeof FAILURE_EVENT = 'mish:failure';

/**
 * What a dialog asks, for a message that can stand for it: "Close" (which closes the dialog) is then the safe answer,
 * with its own label and the focus, and the other answer stands next to it.
 */
export interface LazyQuestion {
  title: string;
  text: string;
  stayLabel: string;
  leaveLabel: string;
  onLeave: () => void;
  /** A third answer, offered when both are given. */
  saveLabel?: string | undefined;
  onSave?: (() => void) | undefined;
}

export interface LazySectionProps {
  /** Lazy parts made by `lazyRetry`. */
  children: ReactNode;
  /** While the code loads. */
  fallback?: ReactNode;
  /**
   * For a part that is a dialog: the failure is shown over the page with the focus on its retry, and the author can
   * close it (this callback closes the dialog). Without it, the message stands where the part would be.
   */
  onClose?: (() => void) | undefined;
  /** Shown over the page like a dialog's, for a dialog that cannot be closed. */
  floating?: boolean;
  /** Where a floating message and the waiting state go; default the page. A host that can go fullscreen passes its root. */
  container?: Element | null | undefined;
  question?: LazyQuestion | undefined;
  /** What the part is, as its heading says: the message names it, so that several on one page are told apart (#667). */
  name?: string | undefined;
  /**
   * True once the part holds input that its parent does not have, which a retry would not bring back: from then on what
   * it throws goes to the next boundary.
   */
  holdsInput?: () => boolean;
}

interface State {
  failure?: { error: unknown } | undefined;
  /** Failed retries of this failure. */
  tries: number;
  pending?: boolean;
  /** The keyboard was on the retry that brought the part: it goes to the part. */
  refocus?: boolean;
}

/** A part that did not arrive goes to the errors the page counts; also for code loaded by hand. */
export function reportFailedPart(cause: unknown): void {
  // The error class only: its message may name an address.
  const errorName = cause instanceof Error ? cause.name : 'NonError';
  const detail: FailureDetail = { kind: 'chunk', errorName };
  window.dispatchEvent(new CustomEvent(failureEvent, { detail }));
}

/**
 * The message of a dialog, at the start of the body in React Aria's top layer: another open dialog does not make it
 * inert, however late it appears, and a click in it is not a click outside that dialog.
 */
function overPage(message: ReactNode, container?: Element | null): ReactNode {
  if (typeof document === 'undefined') return message;
  if (container) return createPortal(message, container);
  let layer = document.querySelector<HTMLElement>('[data-mish-top-layer]');
  if (!layer) {
    layer = document.createElement('div');
    layer.dataset['mishTopLayer'] = '';
    layer.dataset['reactAriaTopLayer'] = 'true';
    // At the start: the toasts anchor to the messages, which have to precede them.
    document.body.prepend(layer);
  }
  return createPortal(message, layer);
}

/**
 * Stands for a dialog on its way, said only once that takes long: until then it is neither seen nor anchored (the toasts
 * stack over what is), and the region is there to be filled, so that it is read out. Escape gives the dialog up.
 */
function Waiting({ onClose, text, container }: { text: string } & Pick<LazySectionProps, 'onClose' | 'container'>) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), 500);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    // Before the page's own handlers: the key is for the dialog that is not there yet.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !onClose) return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [onClose]);
  return overPage(
    <div className={late ? `${styles.floating} ${styles.waiting}` : styles.unseen} role="status">
      {late ? text : null}
    </div>,
    container,
  );
}

type Translate = (key: string, options?: Record<string, string>) => string;

class Boundary extends Component<LazySectionProps & { t: Translate }, State> {
  override state: State = { tries: 0 };
  private part: HTMLDivElement | null = null;
  /** What had the keyboard before the message of a dialog took it: what opened the dialog. */
  private opener: Element | null = null;

  /** A load that failed, or anything thrown once one has (see {@link hasLoadFailed}). */
  private keeps(error: unknown): boolean {
    return !this.props.holdsInput?.() && (error instanceof LoadFailure || hasLoadFailed());
  }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { failure: { error } };
  }

  override componentDidCatch(error: unknown): void {
    if (!this.keeps(error)) return;
    if (error instanceof LoadFailure) error.renew();
    reportFailedPart(error instanceof LoadFailure ? error.cause : error);
  }

  override componentDidUpdate(_: LazySectionProps, previous: State): void {
    if (previous.failure && !this.state.failure && this.state.refocus) this.part?.focus();
  }

  private get floats(): boolean {
    return this.props.floating === true || this.props.onClose !== undefined;
  }

  private readonly holdFocus = (retry: HTMLButtonElement | null): void => {
    if (!retry || document.activeElement === retry) return;
    if (this.floats) this.opener = document.activeElement;
    // In the page: only back to where the keyboard was, when the part failed again right after a retry.
    else if (!this.state.refocus || document.activeElement !== document.body) return;
    retry.focus();
  };

  /** So that the dialog (or closing the message) returns the keyboard to what opened it. */
  private back(): void {
    (this.opener as HTMLElement | null)?.focus();
  }

  /**
   * While the message is open Escape is its own, wherever the keyboard is, so a dialog under it stays: from outside it
   * brings the keyboard back to the safe answer, from inside it closes the message.
   */
  private readonly holdEscape = (message: HTMLDivElement | null) => {
    if (!message) return;
    const escape = (event: KeyboardEvent) => {
      const { onClose, question } = this.props;
      if (event.key !== 'Escape' || !onClose) return;
      const inside = message.contains(document.activeElement);
      if (!inside && this.isElsewhere(document.activeElement)) return;
      event.stopImmediatePropagation();
      if (inside) this.dismiss(onClose);
      else message.querySelectorAll('button')[question ? 1 : 0]?.focus();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  };

  /** In what has the key for itself: another message, or a menu, a list or a dialog opened over this one's page. */
  private isElsewhere(at: Element | null): boolean {
    if (!at || at === document.body) return false;
    const layers = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
    const opened = '[aria-haspopup][aria-expanded="true"], [role="combobox"][aria-expanded="true"]';
    if (at.closest('[data-mish-top-layer]') || at.matches(opened)) return true;
    return at.closest(layers) !== (this.opener?.closest(layers) ?? null);
  }

  /** Past an end of the message the keyboard goes on from what opened the dialog, not from the start of the body. */
  private readonly leave = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const buttons = event.currentTarget.querySelectorAll('button');
    if (event.key !== 'Tab' || event.target !== buttons[event.shiftKey ? 0 : buttons.length - 1]) return;
    this.back();
    // Forwards the browser's own step follows, from there; also backwards when nothing took the focus.
    if (!event.shiftKey || document.activeElement === event.target) return;
    event.preventDefault();
    event.stopPropagation();
  };

  /** Closing the message answers as closing the dialog would. */
  private dismiss(onClose: () => void): void {
    this.back();
    onClose();
  }

  private retry(error: unknown, pressed: Element): void {
    if (this.state.pending) return;
    this.setState({ pending: true });
    // An error that was not a load has nothing to fetch: the part is only rendered again.
    Promise.resolve(error instanceof LoadFailure ? error.retry() : undefined).then(
      () => {
        const held = document.activeElement === pressed;
        if (this.floats && held) this.back();
        this.setState(({ tries }) => ({
          pending: false,
          failure: undefined,
          tries: tries + 1,
          refocus: !this.floats && held,
        }));
      },
      () => this.setState(({ tries }) => ({ pending: false, tries: tries + 1 })),
    );
  }

  /**
   * A dialog counts as open (`data-mish-dialog`, as the dialog itself) also while its code is on its way, when the page
   * holds nothing else of it.
   */
  private marked(part: ReactNode): ReactNode {
    return this.floats ? (
      <>
        <span hidden data-mish-dialog="" />
        {part}
      </>
    ) : (
      part
    );
  }

  override render(): ReactNode {
    const { failure, tries, pending, refocus } = this.state;
    const { children, fallback, onClose, question, name, container, t } = this.props;
    if (!failure) {
      const content = (
        <Suspense
          fallback={
            fallback ??
            (this.floats ? <Waiting onClose={onClose} container={container} text={t('lazyLoading')} /> : null)
          }
        >
          {children}
        </Suspense>
      );
      // A focusable wrapper only for the keyboard of a retry: nothing changes around a part otherwise.
      return !refocus ? (
        this.marked(content)
      ) : (
        <div
          ref={(node) => {
            this.part = node;
          }}
          tabIndex={-1}
          className={styles.part}
        >
          {content}
        </div>
      );
    }
    const { error } = failure;
    if (!this.keeps(error)) throw error;
    const message = (
      <div
        ref={this.holdEscape}
        className={this.floats ? styles.floating : styles.part}
        onKeyDown={this.floats ? this.leave : undefined}
      >
        <Notification
          tone="warning"
          title={question?.title ?? (name ? t('lazyFailed.partTitle', { part: name }) : t('lazyFailed.title'))}
          // Plain buttons: the Button component here would ship React Aria's button a second time with every editor.
          action={
            <div className={styles.actions}>
              <button
                type="button"
                ref={question ? undefined : this.holdFocus}
                aria-disabled={pending}
                // Safari gives a clicked button no focus and takes it away from a focused one: the retry keeps it (#527).
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.currentTarget.focus();
                }}
                onClick={(event) => this.retry(error, event.currentTarget)}
              >
                {t('lazyFailed.retry')}
              </button>
              {onClose ? (
                <button type="button" ref={question && this.holdFocus} onClick={() => this.dismiss(onClose)}>
                  {question?.stayLabel ?? t('lazyFailed.close')}
                </button>
              ) : null}
              {question ? (
                <button type="button" onClick={question.onLeave}>
                  {question.leaveLabel}
                </button>
              ) : null}
              {question?.saveLabel && question.onSave ? (
                <button type="button" onClick={question.onSave}>
                  {question.saveLabel}
                </button>
              ) : null}
            </div>
          }
        >
          {question?.text}
          {/* Once a retry did not help, or nothing was left to fetch. A new node each time: announced again. */}
          {tries > 0 || !(error instanceof LoadFailure) ? <span key={tries}> {t('lazyFailed.text')}</span> : null}
        </Notification>
      </div>
    );
    return this.floats ? this.marked(overPage(message, container)) : message;
  }
}

/**
 * Suspense with a boundary for code that does not arrive (#527): the page and its input stay, a message with a retry
 * stands for the part. Before the first failed load any other error goes to the next boundary, as without this one;
 * after it the section keeps every error.
 */
export function LazySection(props: LazySectionProps) {
  const { t } = useTranslation('common');
  return <Boundary {...props} t={t as unknown as Translate} />;
}
