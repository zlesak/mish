import { lazy, Suspense } from 'react';
import { useTranslation } from '@mish/i18n';
import type { SceneViewProps } from './SceneView';
import slot from '../SceneSlot.module.css';

// The viewer and three come from the shared singletons (MF-01), loaded after the text of the chapter is on screen.
const SceneView = lazy(() => import('./SceneView'));

/**
 * The model under the text (board KDetail): the same viewer as the model detail, switched with the subchapter. While
 * its code loads, a box of the viewer's size keeps the place (CLS ≤ 0.1, nfr.md; SceneSlot of W14).
 */
export function Scene(props: SceneViewProps) {
  const { t } = useTranslation('chapters');
  return (
    <Suspense
      fallback={
        <div className={slot.slot}>
          <p role="status">{t('reader.model.loading')}</p>
        </div>
      }
    >
      <SceneView {...props} />
    </Suspense>
  );
}
