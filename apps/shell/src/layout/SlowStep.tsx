import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { HISTORY_STEP_EVENT } from '@mish/ui/page';
import { PageLoading } from './PageLoading';
import { currentPlace, goToPlace, type Place } from './place';
import { SeenPage } from './unseenStep';
import styles from './SlowStep.module.css';

/** A step that has not shown its page by then is said to be on its way (#821). */
const SIGN_STEP_MS = 200;
/** A step that has not shown its page by then is slow; a quicker one shows no loading page. */
const SLOW_STEP_MS = 1000;

/**
 * Calls `changed` after every change of the address by the router (a push, a replace, Back and Forward), with the event
 * for a step of the history (Back, Forward).
 */
function watchAddress(changed: (step?: Event) => void): () => void {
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
  // Back and Forward are heard of before the router learns of them (`watchHistorySteps`): it may have its page on
  // screen before a later `popstate` listener runs, and a Back to the page a slow step left would then show its loading
  // page once more, which would take the page's focus (#762).
  window.addEventListener(HISTORY_STEP_EVENT, changed);
  return () => {
    window.removeEventListener(HISTORY_STEP_EVENT, changed);
    own.forEach((restore) => restore());
  };
}

/**
 * #763: the router moves to a page in a transition, so React keeps the old page until the new one is ready: a slow file
 * inside a part of the application said nothing. After {@link SIGN_STEP_MS} a bar at the top and a screen reader's
 * message say that the step has begun (#821), with the old page as it was. Once the address is ahead of the page for {@link SLOW_STEP_MS}, the
 * loading page of a page opened directly takes its place (and says after 10 seconds that it takes long, #756). The old
 * page stays mounted, hidden, so that the transition goes on as before and Back finds it as it was.
 */
export function SlowStep({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const shownRef = useRef(pathname);
  /**
   * The page still shown once its step is said to be on its way, the address on its way (with its query and fragment),
   * and whether the step became slow.
   */
  const [step, setStep] = useState<{ from: string; to: string; slow?: boolean }>();
  const { t } = useTranslation('shell');
  /** The place in the page still shown, kept while its loading page stands in for it. */
  const leftRef = useRef<Place>(undefined);
  useLayoutEffect(() => {
    shownRef.current = pathname;
    // The next page came: nothing of the old one is to be brought back by a later change of this address.
    leftRef.current = undefined;
  }, [pathname]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unwatch = watchAddress((back) => {
      clearTimeout(timer);
      const { pathname: path, search, hash } = window.location;
      const to = path + search + hash;
      // Left behind for good once another page was shown: a return to it starts with it in sight.
      setStep((was) => (was?.from === shownRef.current ? { ...was, to } : undefined));
      if (path === shownRef.current) {
        // The page still mounted, after its loading page. A step of the history (not a link to it) also returns to the
        // place in it, once the page is laid out again; its title and the focus follow by themselves (#775).
        const left = leftRef.current;
        leftRef.current = undefined;
        if (left && back) timer = setTimeout(() => goToPlace(left));
        return setStep(undefined);
      }
      timer = setTimeout(() => {
        if (window.location.pathname === shownRef.current) return;
        setStep((was) => was ?? { from: shownRef.current, to });
        timer = setTimeout(() => {
          if (window.location.pathname === shownRef.current) return;
          leftRef.current ??= currentPlace();
          setStep({ from: shownRef.current, to, slow: true });
        }, SLOW_STEP_MS - SIGN_STEP_MS);
      }, SIGN_STEP_MS);
    });
    return () => {
      clearTimeout(timer);
      unwatch();
    };
  }, []);
  const current = step?.from === pathname ? step : undefined;
  const slow = !!current?.slow;
  return (
    <>
      {/* First, so that its <main> is the one an id finds. */}
      {/* Under the address on its way, which the router does not give yet: the header marks that section. */}
      {current?.slow ? (
        <Routes location={current.to}>
          <Route path="*" element={<PageLoading said />} />
        </Routes>
      ) : null}
      {/* There from the start, so that a change of its text is read. Not a `status` role: pages have their own. */}
      <p className={styles.sign} aria-live="polite">
        {current && !slow ? t('shell:remote.loading') : ''}
      </p>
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
      {/*
       * The one boundary of every page, of the shell and of the remotes. It is already there when a link leads on, so
       * the transition keeps the old page until the code has come; one that came with the page would show its loading
       * page at once, and React would keep it there for 300 ms (NAV-017, #827).
       */}
      <Suspense fallback={<PageLoading />}>
        <Routes>{children}</Routes>
        <SeenPage />
      </Suspense>
    </SlowStep>
  );
}
