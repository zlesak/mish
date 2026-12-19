// Targets of the tour's steps (#456): elements marked `data-tour="<name>"` by the shell and the remotes.

/** Target names are lowercase words joined by hyphens, so they need no escaping in a selector. */
export const TARGET_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function targetSelector(name: string): string {
  if (!TARGET_NAME.test(name)) throw new Error(`tour target "${name}" is not lowercase words joined by hyphens`);
  return `[data-tour="${name}"]`;
}

/** Rendered and not hidden (a collapsed mobile menu, `hidden`, `display: none`). */
export function isShown(element: Element): boolean {
  if (element.closest('[hidden]')) return false;
  const check = (element as Element & { checkVisibility?: () => boolean }).checkVisibility;
  // Browsers without checkVisibility (Safari before 17.4) and jsdom: present and not `hidden` counts as shown.
  return typeof check === 'function' ? check.call(element) : true;
}

/** The first shown element with this target name, or null. */
export function findTarget(name: string, root: ParentNode = document): HTMLElement | null {
  for (const element of root.querySelectorAll<HTMLElement>(targetSelector(name))) if (isShown(element)) return element;
  return null;
}

/**
 * Waits up to `timeoutMs` for the target to appear (a step on another page: the remote loads first). A target that is
 * in the page but not shown (a narrow layout hides it) does not wait for the timeout: it is missing at once.
 */
export function waitForTarget(name: string, timeoutMs: number, signal: AbortSignal): Promise<HTMLElement | null> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(null);
      return;
    }
    const settle = (element: HTMLElement | null) => {
      observer.disconnect();
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(element);
    };
    const check = () => {
      const present = document.querySelector(targetSelector(name));
      if (!present) return;
      settle(findTarget(name));
    };
    const onAbort = () => settle(null);
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => settle(null), timeoutMs);
    signal.addEventListener('abort', onAbort);
    observer.observe(document.body, { childList: true, subtree: true });
    check();
  });
}
