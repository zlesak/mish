import { Link } from 'react-router';
import { ContentView } from '@mish/content/react';
import { useTranslation } from '@mish/i18n';
import { docsHref, paths } from '../paths';
import { ShellPage } from '../layout/ShellPage';
import { NotFoundPage } from '../errors/NotFoundPage';
import { areaLabel, audience } from './DocsOverviewPage';
import { DOCS_BASE, guideProblems, isDocsImage, mayRead, neighbours, type DocsGuide } from './guide';
import { useAuth } from '@mish/auth';
import { useDocsJson } from './useDocsJson';
import { useVisibleEntries } from './useVisibleEntries';
import styles from './Docs.module.css';

/** `/dokumentace/:guideId`: numbered steps and figures with captions (the reader of @mish/content), related, previous/next. */
export function DocsGuidePage({ guideId }: { guideId: string }) {
  const { t } = useTranslation('docs');
  const { user } = useAuth();
  const entries = useVisibleEntries();
  const unsafeId = !/^[a-z][a-z0-9-]*$/.test(guideId);
  const guide = useDocsJson<DocsGuide>(unsafeId ? `${DOCS_BASE}/none.json` : `${DOCS_BASE}/${guideId}.json`);

  const loading = entries.status === 'loading' || (!unsafeId && guide.status === 'loading');
  if (loading)
    return (
      <ShellPage title={t('title')}>
        {/* A guide is longer than the viewport: the box is reserved so the footer does not jump when it arrives (CLS). */}
        <div className={styles.pending}>
          <p role="status">{t('loading')}</p>
        </div>
      </ShellPage>
    );
  const visible = entries.status === 'ready' ? entries.data.visible : [];
  // DOC-007: an unknown, unwritten or not permitted guide is "not found", not an error.
  const allowed = visible.some((entry) => entry.id === guideId);
  if (unsafeId || guide.status === 'missing' || (entries.status === 'ready' && !allowed)) return <NotFoundPage />;
  if (
    guide.status !== 'ready' ||
    entries.status !== 'ready' ||
    guideProblems(guide.data).length > 0 ||
    !mayRead(guide.data.roles, user?.roles ?? [])
  )
    return (
      <ShellPage title={t('title')}>
        <p role="alert">{t('failed')}</p>
      </ShellPage>
    );

  const { previous, next, related } = neighbours(visible, guideId);
  return (
    <ShellPage title={guide.data.title}>
      <nav aria-label={t('breadcrumb')} className={styles.crumbs}>
        <Link to={paths.docs}>{t('title')}</Link>
      </nav>
      <p className={styles.meta}>
        <span>{areaLabel(t, guide.data.area)}</span>
        <span className={styles.role}>{audience(guide.data.roles, t)}</span>
      </p>
      <ContentView content={{ blocks: guide.data.blocks }} isImageAllowed={isDocsImage} className={styles.guide} />
      {related.length > 0 ? (
        <section aria-labelledby="docs-related" className={styles.related}>
          <h2 id="docs-related">{t('related')}</h2>
          <ul>
            {related.map((entry) => (
              <li key={entry.id}>
                <Link to={docsHref(entry.id)}>{entry.title}</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <nav className={styles.nextPrev} aria-label={t('nav.label')}>
        {previous ? (
          <Link className={styles.prev} to={docsHref(previous.id)}>
            <small>{t('nav.previous')}</small>
            <b>{previous.title}</b>
          </Link>
        ) : (
          <span />
        )}
        {next ? (
          <Link className={styles.next} to={docsHref(next.id)}>
            <small>{t('nav.next')}</small>
            <b>{next.title}</b>
          </Link>
        ) : null}
      </nav>
    </ShellPage>
  );
}
