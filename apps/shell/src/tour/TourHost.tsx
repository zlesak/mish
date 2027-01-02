import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useAuth } from '@mish/auth';
import { hasCatalog, useTranslation, type I18n } from '@mish/i18n';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import { showToast } from '@mish/ui/toast';
import type { TourProps, TourStep } from '@mish/ui/tour';
import { KEEP_FOCUS } from '../layout/navigationFocus';
import { composeTour } from './definitions';
import { loadTour, stopTour, tourRunning, type TourModule } from './state';
import { isTouchOnly, stepTexts } from './texts';

/**
 * The tour's texts, asked for by TourGate beside this file (#818): rejects when they are not here, after one more try
 * for ones that failed before. Here and not in texts.tsx, so that no page loads this code.
 */
export async function requireTexts(i18n: I18n): Promise<void> {
  if (hasCatalog(i18n, 'tour')) return;
  await i18n.reloadResources([...i18n.languages], 'tour');
  if (!hasCatalog(i18n, 'tour')) throw new Error('the texts of the tour did not arrive');
}

/** Renders the loaded Tour (the module comes in props, so no component is created during render). */
function LoadedTour({ module, ...props }: TourProps & { module: TourModule }) {
  const { Tour } = module;
  return <Tour {...props} />;
}

/** The longest a step waits for the router to show its page. */
const ARRIVAL_TIMEOUT_MS = 5000;

/**
 * `LEAVE_GUARD_CHECK_EVENT` of `@mish/ui/leave-guard`, written out: importing it would download the leave guard's
 * chunk (with its dialog) at every start of the tour. TourHost.test.tsx keeps the two equal.
 */
export const LEAVE_GUARD_CHECK = 'mish:leave-guard-check';

/**
 * A page has unsaved changes (an editor's leave guard, "Odejít bez uložení?"). The guard catches links and the
 * browser's history; the tour navigates itself, so it asks every guard first.
 */
/** What leaving the page now would lose; `saving`: a save is on its way. */
function unsavedChanges(): { saving?: boolean } | null {
  const detail: { saving?: boolean } = {};
  return window.dispatchEvent(new CustomEvent(LEAVE_GUARD_CHECK, { cancelable: true, detail })) ? null : detail;
}

/**
 * Where the focus goes at the end when the element focused before the tour left with its page: the account menu of the
 * page shown now, looked up again each time (#482: the tour asks again when a still-loading page is replaced right
 * after the end), and only when it is shown; on a phone that is the header's menu button (#655).
 */
const focusFallback = (module: TourModule) => () =>
  module.findTarget('account')?.querySelector<HTMLElement>('button') ?? document.getElementById(MAIN_CONTENT_ID);

/**
 * The guided tour (#456), orchestrated by the shell because its steps live in different remotes: each step first
 * navigates to its page, then the tour waits for the step's `data-tour` target there (skipping it when it does not
 * come). One combined tour for the user's roles. Ending it in any way (finished, Ukončit, Escape, "Zkusit") remembers
 * it as seen for this user and these versions, in this browser.
 */
export function TourHost() {
  // Loaded before the host is (TourGate).
  const { t } = useTranslation('tour');
  const running = useSyncExternalStore(tourRunning.subscribe, tourRunning.get, () => false);
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [module, setModule] = useState<TourModule | null>(null);
  // A step on another page waits until the router has rendered that page: before, the old page is still there, and a
  // target both pages have (the listings' search) would be found on the page that is about to go.
  const hereRef = useRef(pathname);
  const arrivalRef = useRef<{ route: string; done: () => void } | null>(null);
  useEffect(() => {
    hereRef.current = pathname;
    if (arrivalRef.current?.route === pathname) arrivalRef.current.done();
  }, [pathname]);

  useEffect(() => {
    if (!running || module) return undefined;
    let live = true;
    loadTour().then(
      (loaded) => {
        if (live) setModule(loaded);
      },
      (error: unknown) => {
        console.error('tour failed to load', error);
        showToast({ tone: 'danger', title: t('shell:tour.failed') });
        stopTour();
      },
    );
    return () => {
      live = false;
    };
  }, [running, module, t]);

  // Signed out (or the session expired into a visitor) during the tour: it ends.
  useEffect(() => {
    if (running && !user) stopTour();
  }, [running, user]);

  if (!running || !user || !module) return null;
  const tour = composeTour(user.roles);
  const texts = stepTexts(t, isTouchOnly());
  const steps: TourStep[] = tour.steps.map((step) => ({
    id: step.id,
    ...texts[step.id],
    ...(step.target ? { target: step.target } : {}),
    ...(step.tryHref ? { tryHref: step.tryHref } : {}),
  }));
  return (
    <LoadedTour
      module={module}
      steps={steps}
      labels={{
        next: t('next'),
        back: t('back'),
        finish: t('finish'),
        close: t('close'),
        tryIt: t('tryIt'),
        loading: t('loading'),
        progress: (current, total) => t('progress', { current, total }),
      }}
      onStep={(_step, index) => {
        const route = tour.steps[index]?.route;
        if (!route || hereRef.current === route) return undefined;
        // Never past unsaved changes (a form the user opened before the tour, or during it: the tour is non-modal):
        // the tour does not start, or ends, and says why; the form and its changes stay.
        const lost = unsavedChanges();
        if (lost) {
          showToast({ tone: 'warning', title: lost.saving ? t('saving') : t('unsaved') });
          stopTour();
          return undefined;
        }
        return new Promise<void>((resolve) => {
          // A navigation the router does not finish in time does not hold the tour: after the wait the step looks for
          // its target anyway and is skipped when it is not there.
          const timer = setTimeout(() => done(), ARRIVAL_TIMEOUT_MS);
          const done = () => {
            clearTimeout(timer);
            arrivalRef.current = null;
            resolve();
          };
          arrivalRef.current = { route, done };
          void navigate(route, { state: KEEP_FOCUS });
        });
      }}
      onEnd={() => {
        module.markTourSeen(user.id, tour.versions);
        stopTour();
      }}
      returnFocus={focusFallback(module)}
    />
  );
}
