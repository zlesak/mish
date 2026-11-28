import { Link, Route, Routes } from 'react-router';
import { Button } from '@mish/ui/button';
import { showToast } from '@mish/ui/toast';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { ModelCreate } from './ModelCreate';
import { ModelDetail } from './ModelDetail';
import { routes } from './routes';
import { SAMPLE_MODEL_ID } from './sample';

/** Placeholder of the models slice: the page template from the shell, one @mish/ui component and a toast. */
function ModelsPage({ Page, events }: RemoteAppProps) {
  const { t } = useTranslation('models');
  const refresh = () => {
    events.emit('content:changed', { kind: 'model', id: '*' });
    showToast({ tone: 'success', title: t('page.refreshed') });
  };
  return (
    <Page title={t('page.title')} actions={<Button onPress={refresh}>{t('page.refresh')}</Button>}>
      <p>{t('page.intro')}</p>
      <p>
        <Link to={SAMPLE_MODEL_ID}>{t('sample.open')}</Link>
      </p>
    </Page>
  );
}

/**
 * MF-03: the one expose of the remote; routes are relative to the base path the shell mounted it under, and any other
 * path is the shell's 404 page.
 */
export default function ModelsApp(props: RemoteAppProps) {
  const { NotFound } = props;
  return (
    <div data-remote="models" data-base-path={props.basePath}>
      <Routes>
        <Route index element={<ModelsPage {...props} />} />
        <Route path={routes.create.path} element={<ModelCreate {...props} />} />
        <Route path={routes.detail.path} element={<ModelDetail {...props} />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}
