import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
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
