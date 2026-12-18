import { useEffect, useId, useRef, useState, type RefObject } from 'react';

/** What a retry's refetch resolves with (React Query's `refetch()` result has it). */
export interface RetryOutcome {
  readonly isError: boolean;
}

/** Where the keyboard goes after a successful retry: an element (ref), or a function that finds it then. */
export type RetryFocusTarget = RefObject<HTMLElement | null> | (() => HTMLElement | null | undefined);

export interface RetryFocus {
  /** Put on the "Zkusit znovu" button: after a retry that failed again, the new button gets the keyboard back. */
  readonly retryId: string;
  /** Call in the button's press handler with the pressed button and the refetch it starts. */
  readonly arm: (pressed: EventTarget | null, retry: PromiseLike<RetryOutcome>) => void;
}

/**
 * Focus after "Zkusit znovu" (#441, WCAG 2.4.3). A block that could not load shows an error notice with a retry. When
 * the block has no data, React Query puts the query back to `pending` as soon as the retry starts, so the notice and its
 * button give way to a skeleton and the keyboard falls to `<body>`; then the block shows its data or the error again.
 *
 * The focus follows the press's own refetch, not the block's flags: once it resolves without an error and the block
 * shows its content (`shown`), the focus goes to `target` (the block's heading with `tabIndex={-1}`); once it fails
 * (or rejects) and the block shows its error again (`failed`), to the new retry button (`retryId`), so the user can try
 * again. Nothing moves while the retry is pending.
 *
 * Only a retry pressed with the focus on it counts (each press has its own token: an older answer cannot take a newer
 * press's turn), and the focus moves only while it is lost (on `<body>`): a user who has moved on keeps it, and a change
 * nobody pressed for (a refetch on window focus, an invalidation) never moves it.
 */
export interface RetryFocusOptions {
  /**
   * After a retry that failed into a state without a retry button (no element with `retryId`, e.g. the resource is
   * gone: a "not found" page or notice), the keyboard goes to `target` instead of staying on `<body>` (#443). Off by
   * default: a block's heading is no place to land on a failure the block itself does not show.
   */
  readonly fallbackToTarget?: boolean;
}

export function useRetryFocus(
  shown: boolean,
  failed: boolean,
  target: RetryFocusTarget,
  { fallbackToTarget = false }: RetryFocusOptions = {},
): RetryFocus {
  const retryId = useId();
  // The press whose outcome may move the focus (0: none).
  const armedRef = useRef(0);
  const pressesRef = useRef(0);
  const [outcome, setOutcome] = useState<{ readonly press: number; readonly ok: boolean } | null>(null);
  const targetRef = useRef(target);
  useEffect(() => {
    targetRef.current = target;
  });
  useEffect(() => {
    if (!outcome || outcome.press !== armedRef.current) return;
    // Wait for the render that shows what the retry brought: the content, or the error again.
    if (outcome.ok ? !shown : !failed) return;
    armedRef.current = 0;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const to = targetRef.current;
    const targetElement = () => (typeof to === 'function' ? to() : to.current);
    (outcome.ok
      ? targetElement()
      : (document.getElementById(retryId) ?? (fallbackToTarget ? targetElement() : null))
    )?.focus();
  }, [outcome, shown, failed, retryId, fallbackToTarget]);
  const arm = (pressed: EventTarget | null, retry: PromiseLike<RetryOutcome>) => {
    const press = ++pressesRef.current;
    armedRef.current = pressed !== null && pressed === document.activeElement ? press : 0;
    const settle = (ok: boolean) => {
      if (armedRef.current === press) setOutcome({ press, ok });
    };
    retry.then(
      (result) => settle(!result.isError),
      () => settle(false),
    );
  };
  return { retryId, arm };
}
