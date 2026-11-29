import { lazy, Suspense, type ReactNode } from 'react';
import { Route, Routes } from 'react-router';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Skeleton } from '@mish/ui/skeleton';
import { ModelList } from './listing/ModelList';
import { routes } from './routes';

// The listing is the remote's start page and part of its entry chunk; the detail (3D scene) and the upload form are
// their own chunks, so their code and @mish/ui entries (dialogs, upload components) never load with the listing
// (nfr.md listing budget, M2-3).
const ModelDetailPage = lazy(() => import('./detail/ModelDetailPage').then((m) => ({ default: m.ModelDetailPage })));
const ModelCreatePage = lazy(() => import('./form/ModelForm').then((m) => ({ default: m.ModelCreatePage })));
const ModelEditPage = lazy(() => import('./form/ModelForm').then((m) => ({ default: m.ModelEditPage })));

/** While a page's chunk loads: the shell's template with a neutral title, so there is always one h1. */
function Loading({ Page }: RemoteAppProps) {
  const { t } = useTranslation('models');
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
export default function ModelsApp(props: RemoteAppProps) {
  const { NotFound, RequireRole } = props;
  // The role guard sits outside the lazy page: a student is turned away before the form's code is downloaded.
  const lazyPage = (page: ReactNode) => <Suspense fallback={<Loading {...props} />}>{page}</Suspense>;
  return (
    <div data-remote="models" data-base-path={props.basePath}>
      <Routes>
        <Route index element={<ModelList {...props} />} />
        <Route
          path={routes.create.path}
          element={<RequireRole role={routes.create.role}>{lazyPage(<ModelCreatePage {...props} />)}</RequireRole>}
        />
        <Route
          path={routes.edit.path}
          element={<RequireRole role={routes.edit.role}>{lazyPage(<ModelEditPage {...props} />)}</RequireRole>}
        />
        <Route path={routes.detail.path} element={lazyPage(<ModelDetailPage {...props} />)} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}
