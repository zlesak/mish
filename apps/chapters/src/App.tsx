import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Route, Routes } from 'react-router';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Skeleton } from '@mish/ui/skeleton';
import { routes } from './routes';
import { getListModelsByIdsQueryKey } from '@mish/api-client/models';

// The listing and the reader are chunks of their own: the reader (content renderer, 3D scene) never loads the listing's
// @mish/ui entries (filter bar, pagination, badges) and the listing never loads the reader's (nfr.md budgets, M2-3,
// DEVCR-M2-8 budget note).
const ChapterList = lazy(() => import('./list/ChapterList').then((m) => ({ default: m.ChapterList })));
const ChapterReaderPage = lazy(() => import('./reader/ChapterReader').then((m) => ({ default: m.ChapterReaderPage })));

/** While a page's chunk loads: the shell's template with a neutral title, so there is always one h1. */
function Loading({ Page }: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  return (
    <Page title={t('page.title')}>
      <Skeleton label={t('common.loading')} rows={3} />
    </Page>
  );
}

/**
 * MF-03: the one expose of the remote; routes are relative to the base path the shell mounted it under, and any other
 * path is the shell's 404 page.
 */
export default function ChaptersApp(props: RemoteAppProps) {
  const { NotFound, events } = props;
  const queryClient = useQueryClient();
  // A chapter shows models (R25): when one changes elsewhere, the chapter pages read them again.
  useEffect(
    () =>
      events.on('content:changed', ({ kind }) => {
        if (kind === 'model') void queryClient.invalidateQueries({ queryKey: getListModelsByIdsQueryKey() });
      }),
    [events, queryClient],
  );
  const lazyPage = (page: ReactNode) => <Suspense fallback={<Loading {...props} />}>{page}</Suspense>;
  return (
    <div data-remote="chapters" data-base-path={props.basePath}>
      <Routes>
        <Route index element={lazyPage(<ChapterList {...props} />)} />
        <Route path={routes.detail.path} element={lazyPage(<ChapterReaderPage {...props} />)} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}
