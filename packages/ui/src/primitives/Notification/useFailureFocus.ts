import { useEffect, useRef } from 'react';

/**
 * Focus after a failed save (WCAG 2.4.3). A form disables its buttons while it saves, and a browser moves the focus of
 * a disabled button to `<body>`. Once the save ends with a `failure` said in a notice, the focus goes back to the button
 * that started it (`button`), so the keyboard goes on from there and can save again.
 *
 * Only while the focus is lost: a notice that takes it itself, or a user who has moved on, keeps it. `failure` must be a
 * new value for every failed save. `covered` = a dialog stands over the form (the question about leaving): the focus
 * goes back only once it is gone.
 */
export function useFailureFocus(failure: unknown, button: () => HTMLElement | null | undefined, covered = false): void {
  const buttonRef = useRef(button);
  useEffect(() => {
    buttonRef.current = button;
  });
  const coveredRef = useRef(false);
  useEffect(() => {
    if (covered) {
      coveredRef.current = true;
      return;
    }
    const focus = () => {
      const active = document.activeElement;
      if (failure && (!active || active === document.body)) buttonRef.current()?.focus();
    };
    if (!coveredRef.current) return focus();
    coveredRef.current = false;
    // After the closed dialog has given the focus back.
    const frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [failure, covered]);
}
