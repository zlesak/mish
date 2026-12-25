// A question about areas whose model is not there any more (#777): what the player and the result share.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Notification } from '@mish/ui/notification';
import styles from './Player.module.css';

/** Stable, so it runs once, when the message appears. */
const focus = (element: HTMLElement | null) => element?.focus();

/**
 * `lost()`: the model of `id` (a question or a file) is gone; `blocks` are what the message is going to replace. The focus counts as theirs
 * also when it fell to the body from there: "try again" of a failed load goes away before the answer says "gone".
 */
export function useModelGone(id: string, ...blocks: RefObject<Element | null>[]) {
  const [state, setState] = useState<{ id: string; hadFocus: boolean }>();
  // Gone is said about this visit only: whoever comes back asks for the model again.
  if (state && state.id !== id) setState(undefined);
  const blocksRef = useRef(blocks);
  const wasInsideRef = useRef(false);
  const inside = (node: EventTarget | null) =>
    blocksRef.current.some((block) => block.current?.contains(node as Node | null));
  useEffect(() => {
    // A press on something that takes no focus counts as well: elsewhere it leaves the blocks.
    const moved = (event: Event) => {
      wasInsideRef.current = inside(event.target);
    };
    document.addEventListener('focusin', moved);
    document.addEventListener('pointerdown', moved);
    return () => {
      document.removeEventListener('focusin', moved);
      document.removeEventListener('pointerdown', moved);
    };
  }, []);
  const lost = () => {
    const active = document.activeElement;
    const fell = active === null || active === document.body;
    const hadFocus = fell ? wasInsideRef.current : inside(active);
    // Once: a later report would find the blocks gone and take back that the focus was in them.
    setState((said) => (said?.id === id ? said : { id, hadFocus }));
  };
  const gone = state !== undefined && state.id === id;
  return { gone, takesFocus: gone && state.hadFocus, lost };
}

/**
 * The region that says the message, there before its text so that it is read out. Silent when the message takes the
 * focus, which reads it already.
 */
export function GoneAnnouncement({ text }: { text: string }) {
  return (
    <p role="status" aria-live="polite" className={styles.visuallyHidden}>
      {text}
    </p>
  );
}

export function GoneMessage(props: { tone: 'info' | 'warning'; title: string; body: string; takesFocus: boolean }) {
  return (
    <div tabIndex={-1} ref={props.takesFocus ? focus : null}>
      <Notification tone={props.tone} live="off" title={props.title}>
        {props.body}
      </Notification>
    </div>
  );
}
