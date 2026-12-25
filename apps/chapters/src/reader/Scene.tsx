import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import type { SceneViewProps } from './SceneView';
import slot from '../SceneSlot.module.css';

// The viewer and three come from the shared singletons (MF-01), loaded after the text of the chapter is on screen.
const SceneView = lazyRetry(() => import('./SceneView'));

/**
 * The model of the step shown (board KDetail): the same viewer as the model detail, switched with the subchapter. While
 * its code loads, a box of the viewer's size keeps the place (CLS ≤ 0.1, nfr.md; SceneSlot of W14).
 */
export function Scene({ Waiting, ...props }: SceneViewProps & Pick<RemoteAppProps, 'Waiting'>) {
  const { t } = useTranslation('chapters');
  return (
    <LazySection
      name={t('reader.parts.scene')}
      fallback={
        <div className={slot.slot}>
          {/* #764: the reader's wait says when it takes long and offers a reload; an editor, which holds typed text,
              passes none. */}
          {Waiting ? <Waiting label={t('reader.model.loading')} /> : <p role="status">{t('reader.model.loading')}</p>}
        </div>
      }
    >
      <SceneView {...props} />
    </LazySection>
  );
}
