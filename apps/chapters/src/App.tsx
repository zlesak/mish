import { useEffect } from 'react';
import { Link, Route, Routes } from 'react-router';
import { EmptyState } from '@mish/ui/empty-state';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { ChapterSample } from './ChapterSample';
import { routes } from './routes';

/** Placeholder of the chapters slice: the page template from the shell, the #66 empty state and a sample chapter. */
function ChaptersPage({ Page, events }: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  // Chapters show models; when a model changes, the chapter queries will be invalidated here (#23).
  useEffect(() => events.on('content:changed', () => undefined), [events]);
  return (
    <Page title={t('page.title')}>
      <EmptyState kind="no-content" title={t('page.empty')} description={t('page.emptyText')} />
      <p>
        <Link to={routes.sample.path}>{t('sample.open')}</Link>
      </p>
    </Page>
  );
}

/**
 * MF-03: the one expose of the remote; routes are relative to the base path the shell mounted it under, and any other
 * path is the shell's 404 page.
 */
export default function ChaptersApp(props: RemoteAppProps) {
  const { NotFound } = props;
  return (
    <div data-remote="chapters" data-base-path={props.basePath}>
      <Routes>
        <Route index element={<ChaptersPage {...props} />} />
        <Route path={routes.sample.path} element={<ChapterSample {...props} />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}
