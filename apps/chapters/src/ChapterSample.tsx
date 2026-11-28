import { lazy, Suspense } from 'react';
import { getAccessToken } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import slot from './SceneSlot.module.css';
// The 3D viewer's test fixture, emitted as a hashed asset of this remote (/remotes/chapters/static/...), like the
// models remote does for its sample (apps/models/src/sample.ts).
import sampleModel from '../../../packages/3d-viewer/fixtures/sample_model.glb';

const SAMPLE_MODEL_ID = 'ukazka-kapitoly';

// The viewer and three come from the shared singletons (MF-01), loaded only on a route with a scene.
const ModelViewer = lazy(() => import('@mish/3d-viewer').then((module) => ({ default: module.ModelViewer })));

/**
 * Placeholder chapter detail with the 3D scene (W14): a chapter shows the model it talks about. It is the second
 * remote with a scene, so the e2e proves `three` and the viewer are downloaded once when the user moves between the
 * scenes of both remotes. Replaced by the real chapter detail with the chapters slice (#23).
 */
export function ChapterSample({ Page }: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  return (
    <Page title={t('sample.title')}>
      <p>{t('sample.intro')}</p>
      <Suspense
        fallback={
          <div className={slot.slot}>
            <p role="status">{t('sample.loading')}</p>
          </div>
        }
      >
        <ModelViewer
          models={[{ id: SAMPLE_MODEL_ID, url: sampleModel, main: true }]}
          activeModelId={SAMPLE_MODEL_ID}
          modelName={t('sample.model')}
          getToken={getAccessToken}
        />
      </Suspense>
    </Page>
  );
}
