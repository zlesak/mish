import { useLayoutEffect, useRef, type FocusEvent, type ReactNode, type RefObject } from 'react';
import styles from './ModelForm.module.css';

/** Content that may go away on its own: a focus inside it goes to `fallbackRef` instead of being lost. */
export function KeepFocus({
  fallbackRef,
  children,
}: {
  fallbackRef: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const fallback = fallbackRef.current;
    // The cleanup runs while the content is still in the document.
    return () => {
      if (box?.contains(document.activeElement)) fallback?.focus();
    };
  }, [fallbackRef]);
  return (
    <div ref={boxRef} className={styles.contents}>
      {children}
    </div>
  );
}

/**
 * For a box that stays while its controls come and go, or turn disabled, as its state changes: the focus such a control
 * had goes to `fallbackRef`. The handlers belong on the box.
 */
export function useKeptFocus(fallbackRef: RefObject<HTMLElement | null>) {
  const heldRef = useRef<Element>(null);
  const gone = (element: Element) => !element.isConnected || element.matches(':disabled');
  useLayoutEffect(() => {
    const held = heldRef.current;
    if (!held || !gone(held)) return;
    heldRef.current = null;
    if (document.activeElement === held || document.activeElement === document.body) fallbackRef.current?.focus();
  });
  return {
    onFocus: (event: FocusEvent) => {
      heldRef.current = event.target;
    },
    /** The teacher left by their own hand: nothing to keep. */
    onBlur: (event: FocusEvent) => {
      if (!gone(event.target)) heldRef.current = null;
    },
  };
}
