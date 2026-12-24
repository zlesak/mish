import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Routes, useLocation } from 'react-router';
import { PageLoading } from './PageLoading';
import { focusContent } from './navigationFocus';
import styles from './SlowStep.module.css';

/** A step that has not shown its page by then is slow; a quicker one shows no loading page. */
const SLOW_STEP_MS = 1000;

/** Calls `changed` after every change of the address by the router (a push, a replace, Back and Forward). */
function watchAddress(changed: () => void): () => void {
  const { history } = window;
  // The properties as they were (normally none: the methods come from the prototype).
  const own = (['pushState', 'replaceState'] as const).map((name) => {
    const was = Object.getOwnPropertyDescriptor(history, name);
    const write = history[name].bind(history);
    history[name] = (...args) => {
      write(...args);
      changed();
    };
    return () => (was ? Object.defineProperty(history, name, was) : delete (history as Partial<History>)[name]);
  });
  window.addEventListener('popstate', changed);
  return () => {
    window.removeEventListener('popstate', changed);
    own.forEach((restore) => restore());
  };
}

/**
 * #763: the router moves to a page in a transition, so React keeps the old page until the new one is ready: a slow file
 * inside a part of the application said nothing. Once the address is ahead of the page for {@link SLOW_STEP_MS}, the
 * loading page of a page opened directly takes its place (and says after 10 seconds that it takes long, #756). The old
 * page stays mounted, hidden, so that the transition goes on as before and Back finds it as it was.
 */
export function SlowStep({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const shownRef = useRef(pathname);
  /** The page still shown when its step became slow. */
  const [behind, setBehind] = useState<string>();
  useLayoutEffect(() => {
    shownRef.current = pathname;
  }, [pathname]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let title: string | undefined;
    const unwatch = watchAddress(() => {
      clearTimeout(timer);
      // Left behind for good once another page was shown: a return to it starts with it in sight.
      setBehind((was) => (was === shownRef.current ? was : undefined));
      if (window.location.pathname === shownRef.current) {
        // Back to the page still mounted, after its loading page: it does not set its title again, and no new page
        // comes to take the focus.
        if (title !== undefined) {
          document.title = title;
          timer = setTimeout(focusContent);
        }
        title = undefined;
        return setBehind(undefined);
      }
      timer = setTimeout(() => {
        if (window.location.pathname === shownRef.current) return;
        title ??= document.title;
        setBehind(shownRef.current);
      }, SLOW_STEP_MS);
    });
    return () => {
      clearTimeout(timer);
      unwatch();
    };
  }, []);
  const slow = behind === pathname;
  return (
    <>
      {/* First, so that its <main> is the one an id finds. */}
      {slow ? <PageLoading /> : null}
      <div className={slow ? styles.behind : undefined} inert={slow}>
        {children}
      </div>
    </>
  );
}

/** The shell's routes, with the loading page of a slow step. */
export function SteppedRoutes({ children }: { children: ReactNode }) {
  return (
    <SlowStep>
      <Routes>{children}</Routes>
    </SlowStep>
  );
}
