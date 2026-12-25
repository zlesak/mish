// A question about areas whose model is not there any more (#777): what the player and the result share.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Notification } from '@mish/ui/notification';
import styles from './Player.module.css';

/** Stable, so it runs once, when the message appears. */
const focus = (element: HTMLElement | null) => element?.focus();

/**
 * `lost()`: the model of `fileId` is gone; `blocks` are what the message is going to replace. The focus counts as theirs
 * also when it fell to the body from there: "try again" of a failed load goes away before the answer says "gone".
 */
export function useModelGone(fileId: string, ...blocks: RefObject<Element | null>[]) {
  const [state, setState] = useState<{ fileId: string; hadFocus: boolean }>();
  const askedRef = useRef<string>(undefined);
  const blocksRef = useRef(blocks);
  const wasInsideRef = useRef(false);
  const inside = (node: EventTarget | null) =>
    blocksRef.current.some((block) => block.current?.contains(node as Node | null));
  useEffect(() => {
    const focused = (event: Event) => {
      wasInsideRef.current = inside(event.target);
    };
    // A press elsewhere leaves the blocks without focusing anything.
    const pressed = (event: Event) => {
      if (!inside(event.target)) wasInsideRef.current = false;
    };
    document.addEventListener('focusin', focused);
    document.addEventListener('pointerdown', pressed);
    return () => {
      document.removeEventListener('focusin', focused);
      document.removeEventListener('pointerdown', pressed);
    };
  }, []);
  const lost = () => {
    // Once: a later report would find the blocks gone and take back that the focus was in them.
    if (askedRef.current === fileId) return;
    askedRef.current = fileId;
    const active = document.activeElement;
    const fell = active === null || active === document.body;
    setState({ fileId, hadFocus: fell ? wasInsideRef.current : inside(active) });
  };
  const gone = state !== undefined && state.fileId === fileId;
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
