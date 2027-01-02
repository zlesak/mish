import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { ContentView } from '@mish/content/react';
import { useTranslation } from '@mish/i18n';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import { StatePage } from '@mish/remote-kit/state-page';
import { useRetryFocus } from '@mish/ui/notification';
import { docsHref, paths } from '../paths';
import { ShellPage } from '../layout/ShellPage';
import { LoadingStatus } from '../layout/PageLoading';
import actions from '../layout/actions.module.css';
import { NotFoundPage } from '../errors/NotFoundPage';
import { areaLabel, audience } from './DocsOverviewPage';
import { DOCS_BASE, guideProblems, headingBlocks, isDocsImage, isRoleDocsImage, mayRead, neighbours, type DocsGuide } from './guide';
import { useAuth } from '@mish/auth';
import { useDocsJson } from './useDocsJson';
import { useFontsReady } from './useFontsReady';
import { useGuideImages, useRoleGuide } from './useRoleGuides';
import { useVisibleEntries } from './useVisibleEntries';
import styles from './Docs.module.css';

/**
 * `/help/:guideId`: numbered steps and figures with captions (the reader of @mish/content), related,
 * previous/next. A public guide (no roles) is a static file; any other id is asked from the API (M2-14a), which
 * answers 404 for a guide of another role, so the page shows the same "not found" as for an unknown id (DOC-007).
 * A list or guide that did not load is an error with a retry, the same for every id. A public guide does not wait for
 * the role list: its previous/next and related links, which depend on that list, are added below when it answers.
 */
export function DocsGuidePage({ guideId }: { guideId: string }) {
  const { t, i18n } = useTranslation('docs');
  const { user } = useAuth();
  const entries = useVisibleEntries();
  const unsafeId = !/^[a-z][a-z0-9-]*$/.test(guideId);
  const listed = entries.status === 'ready' ? entries.data.all : entries.publicEntries;
  const known = listed.find((entry) => entry.id === guideId);
  const isPublic = !!known && (known.roles ?? []).length === 0;
  const publicGuide = useDocsJson<DocsGuide>(unsafeId || !isPublic ? null : `${DOCS_BASE}/${guideId}.json`);
  // Without the lists nothing is known to be missing; a public guide does not depend on the role list.
  const listFailed = !isPublic && (entries.status !== 'ready' || entries.data.roleFailed);
  const roleGuide = useRoleGuide(unsafeId || isPublic || listFailed ? null : guideId);
  const images = useGuideImages(roleGuide.status === 'ready' ? roleGuide.data : null);
  const guide = isPublic ? publicGuide : roleGuide;

  // The text of the guide, once there is one: it is drawn when the fonts for it have arrived.
  const fontsReady = useFontsReady(
    guide.status === 'ready' ? `${guide.data.title} ${JSON.stringify(guide.data.blocks)}` : undefined,
  );
  const loading =
    (!isPublic && entries.status === 'loading') ||
    (!unsafeId && guide.status === 'loading') ||
    (!unsafeId && guide.status === 'ready' && !fontsReady) ||
    (!isPublic && roleGuide.status === 'ready' && images.status === 'loading');
  const visible = entries.status === 'ready' ? entries.data.visible : entries.publicEntries;
  const allowed = visible.some((entry) => entry.id === guideId);
  // DOC-007: an unknown, unwritten or not permitted guide is "not found", not an error.
  const notFound = unsafeId || (!listFailed && (guide.status === 'missing' || !allowed));
  const failed =
    !loading &&
    !notFound &&
    (listFailed ||
      guide.status !== 'ready' ||
      guideProblems(guide.data, isPublic ? isDocsImage : isRoleDocsImage).length > 0 ||
      !mayRead(guide.data.roles, user?.roles ?? []));
  // After a pressed retry the keyboard goes to the page, or back to the button when it failed again (#441).
  // A retry may also end on the 404 page, which has no button: the keyboard goes to that page.
  const retryFocus = useRetryFocus(
    !loading,
    failed || (!loading && notFound),
    () => document.getElementById(MAIN_CONTENT_ID),
    {
      fallbackToTarget: true,
    },
  );

  // A link to a section (a hit of the search): the heading is there only once the guide is, after the navigation had
  // already put the keyboard on the page.
  const { hash } = useLocation();
  const shown = !loading && !notFound && !failed;
  useEffect(() => {
    const heading = shown && hash ? document.getElementById(hash.slice(1)) : null;
    if (!heading) return;
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start' });
  }, [shown, hash]);

  if (loading)
    return (
      <ShellPage title={t('title')}>
        {/* A guide is longer than the viewport: the box is reserved so the footer does not jump when it arrives (CLS). */}
        {/* Keyed apart from the guide: a box of its own, not one that moves when the title takes two lines. */}
        <div key="pending" className={styles.pending}>
          <LoadingStatus text={t('loading')} />
        </div>
      </ShellPage>
    );
  if (notFound) return <NotFoundPage />;
  if (failed || guide.status !== 'ready')
    return (
      <StatePage
        Page={ShellPage}
        kind={navigator.onLine ? 'failed' : 'offline'}
        title={t('title')}
        text={t('guideFailed')}
        alert
        actions={
          <button
            type="button"
            className={`${actions.button} ${actions.primary}`}
            id={retryFocus.retryId}
            onClick={(event) =>
              retryFocus.arm(event.currentTarget, listFailed ? entries.retry(guideId) : guide.retry())
            }
          >
            {t('error.retry', { ns: 'shell' })}
          </button>
        }
      />
    );

  // No links until the whole list is known: they would change under the reader.
  const links = entries.status === 'ready' ? neighbours(visible, guideId) : undefined;
  return (
    <ShellPage title={guide.data.title}>
      <div key="guide" className={styles.reading}>
        <nav aria-label={t('breadcrumb')} className={styles.crumbs}>
          <Link to={paths.docs}>{t('title')}</Link>
        </nav>
        <p className={styles.meta}>
          <span>{areaLabel(t, guide.data.area)}</span>
          <span className={styles.role}>{audience(guide.data.roles, t)}</span>
        </p>
        {/* #1056: the guides are written in Czech whatever the language of the application. */}
        {i18n.language === 'en' ? <p className={styles.intro}>{t('czechOnly')}</p> : null}
        {/* The guides are Czech also in the English application (#882): said on their text, for a screen reader. */}
        <div lang="cs">
          {isPublic ? (
            <ContentView
              content={{ blocks: headingBlocks(guide.data.blocks) }}
              isImageAllowed={isDocsImage}
              className={styles.guide}
            />
          ) : images.status === 'ready' ? (
            <ContentView
              content={{ blocks: headingBlocks(images.data.blocks) }}
              isImageAllowed={(url) => images.data.allowed.has(url)}
              // Only an image that did not load is left as one "by id" (useGuideImages).
              renderImage={({ alt }) => (
                <span lang={i18n.language === 'en' ? 'en' : undefined}>{t('imageFailed', { alt })}</span>
              )}
              className={styles.guide}
            />
          ) : null}
        </div>
        {links && links.related.length > 0 ? (
          <section aria-labelledby="docs-related" className={styles.related}>
            <h2 id="docs-related">{t('related')}</h2>
            <ul>
              {links.related.map((entry) => (
                <li key={entry.id}>
                  <Link to={docsHref(entry.id)}>{entry.title}</Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {links ? (
          <nav className={styles.nextPrev} aria-label={t('nav.label')}>
            {links.previous ? (
              <Link className={styles.prev} to={docsHref(links.previous.id)}>
                <small>{t('nav.previous')}</small>
                <b>{links.previous.title}</b>
              </Link>
            ) : (
              <span />
            )}
            {links.next ? (
              <Link className={styles.next} to={docsHref(links.next.id)}>
                <small>{t('nav.next')}</small>
                <b>{links.next.title}</b>
              </Link>
            ) : null}
          </nav>
        ) : null}
      </div>
    </ShellPage>
  );
}
