import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { Skeleton } from '@mish/ui/skeleton';
import { reloadForRetry } from '../errors/retry';
import actions from './actions.module.css';
import { focusContent } from './navigationFocus';
import { startAtTop } from './place';
import styles from './PageLoading.module.css';
import { ShellPage } from './ShellPage';

/** A file that neither arrives nor fails says nothing: from then on a reload is offered (#716). */
const SLOW_MS = 10_000;

/**
 * The wait that just ended. One navigation can show two loading pages in turn (the shell's, then the remote's own): the
 * second, which takes the first one's place in the same commit, goes on with its time and its focus on the reload.
 */
let ended: { path: string; since: number; at: number; focused: boolean; taken?: boolean } | undefined;
const HANDOVER_MS = 100;

/**
 * The content of a page whose code, or a part whose data, is on its way: a skeleton, and once it takes long a said
 * reason and a reload (#756). For what holds nothing typed yet. The shell hands it to the remotes for their pages (the
 * contract's `Waiting`), so that it is not part of @mish/ui's first load.
 */
export function Waiting({ label }: { label: string }) {
  const { t } = useTranslation('common');
  const [slow, setSlow] = useState(false);
  const retryRef = useRef<HTMLButtonElement>(null);
  const refocusRef = useRef(false);
  useLayoutEffect(() => {
    const path = window.location.pathname;
    const now = Date.now();
    const goesOn = ended?.path === path && now - ended.at >= 0 && now - ended.at < HANDOVER_MS ? ended : undefined;
    if (goesOn) goesOn.taken = true;
    const since = goesOn?.since ?? now;
    refocusRef.current = goesOn?.focused ?? false;
    const timer = setTimeout(() => setSlow(true), Math.max(0, SLOW_MS - (now - since)));
    return () => {
      clearTimeout(timer);
      // Read now, not at mount: the button is there only once the wait was long.
      // eslint-disable-next-line @eslint-react/exhaustive-deps, react-hooks/exhaustive-deps
      const button = retryRef.current;
      const left = { path, since, at: Date.now(), focused: button !== null && document.activeElement === button };
      ended = left;
      // #764: what was waited for arrived while the reload had the focus: it goes to the content, not to <body>. After
      // the commit, in which a next loading page takes the wait over.
      if (left.focused)
        queueMicrotask(() => {
          const { taken } = left as NonNullable<typeof ended>;
          if (!taken && document.activeElement === document.body) focusContent();
        });
    };
  }, []);
  useEffect(() => {
    if (slow && refocusRef.current && document.activeElement === document.body) {
      retryRef.current?.focus({ preventScroll: true });
    }
  }, [slow]);
  return (
    <>
      {/* One region from the start, outside anything aria-busy: a change of its text is read, a new region may not be. */}
      <p role="status" className={slow ? undefined : styles.unseen}>
        {slow ? t('common:lazySlow') : label}
      </p>
      {slow ? (
        <button
          ref={retryRef}
          type="button"
          className={`${actions.button} ${actions.secondary} ${styles.retry}`}
          onClick={reloadForRetry}
        >
          {t('common:lazyFailed.retry')}
        </button>
      ) : null}
      <Skeleton />
    </>
  );
}

/** A part of a page whose data may never come. */
export function LoadingStatus({ text }: { text: string }) {
  return <Waiting label={text} />;
}

/**
 * Placeholder page while the code of a lazy shell page (the documentation, the overview) or of a remote loads: the
 * header stays and the content is a skeleton (#667). It does not take the focus a navigation requested (the real page
 * will). Once it takes long it says so and offers a reload; nothing is typed on a page not shown yet (#756). Its h1
 * "Načítám…" is read, not shown. The skeleton's `data-loading` says it is not the page yet: the e2e
 * suite's `settle()` waits until no `[data-loading]` is left (#483). `said`: the step to it was announced already
 * (#821), so only that it takes long is said.
 */
export function PageLoading({ said }: { said?: boolean }) {
  const { t } = useTranslation('shell');
  useLayoutEffect(startAtTop, []);
  return (
    <ShellPage title={t('shell:remote.loading')} titleHidden placeholder>
      <Waiting label={said ? '' : t('shell:remote.loading')} />
    </ShellPage>
  );
}
