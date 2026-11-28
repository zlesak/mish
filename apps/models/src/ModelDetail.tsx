import { lazy, Suspense } from 'react';
import { useParams } from 'react-router';
import { getAccessToken } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import slot from './SceneSlot.module.css';
import { SAMPLE_MODEL_ID, sampleModelUrl } from './sample';

// The viewer and three load only on a route with a scene (nfr.md: 250 kB row, 600 kB route), never on the list.
const ModelViewer = lazy(() => import('@mish/3d-viewer').then((module) => ({ default: module.ModelViewer })));

/**
 * Placeholder model detail with the 3D scene (#20). Until the models API (#23) there is one sample model shipped with
 * the remote; any other id is the shell's 404 page.
 */
export function ModelDetail({ Page, NotFound }: RemoteAppProps) {
  const { t } = useTranslation('models');
  const { modelId } = useParams();
  if (modelId !== SAMPLE_MODEL_ID) return <NotFound />;
  const name = t('sample.name');
  return (
    <Page title={name}>
      <Suspense
        fallback={
          <div className={slot.slot}>
            <p role="status">{t('sample.loading')}</p>
          </div>
        }
      >
        <ModelViewer
          models={[{ id: SAMPLE_MODEL_ID, url: sampleModelUrl, main: true }]}
          activeModelId={SAMPLE_MODEL_ID}
          modelName={name}
          getToken={getAccessToken}
        />
      </Suspense>
    </Page>
  );
}
