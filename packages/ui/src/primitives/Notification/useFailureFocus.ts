import { useEffect, useRef } from 'react';

/**
 * Focus after a failed save (WCAG 2.4.3). A form disables its buttons while it saves, and a browser moves the focus of
 * a disabled button to `<body>`. Once the save ends with a `failure` said in a notice, the focus goes back to the button
 * that started it (`button`), so the keyboard goes on from there and can save again.
 *
 * Only while the focus is lost: a notice that takes it itself, or a user who has moved on, keeps it. `failure` must be a
 * new value for every failed save.
 */
export function useFailureFocus(failure: unknown, button: () => HTMLElement | null | undefined): void {
  const buttonRef = useRef(button);
  useEffect(() => {
    buttonRef.current = button;
  });
  useEffect(() => {
    const active = document.activeElement;
    if (failure && (!active || active === document.body)) buttonRef.current()?.focus();
  }, [failure]);
}
