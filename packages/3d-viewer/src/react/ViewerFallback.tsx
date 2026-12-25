import { useImperativeHandle, useRef } from 'react';
import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import { offeredAreas, offeringTexture, visibleAreas, type ViewerArea } from './areas';
import { SelectionRow } from './SelectionRow';
import { CorrectAreaNote, selectedText } from './SelectionNotes';
import { AreasContent, TextureContent } from './SpecimenContent';
import { selectionTexture, specimen } from './specimen';
import { resolveArea, useAreaSelection, useDropForGood } from './useAreaSelection';
import type { ViewerSettings } from './viewerProps';
import styles from './ModelViewer.module.css';

/** No WebGL 2: a clear message, the poster and the area list – never an empty canvas (docs/nfr.md). */
export function ViewerFallback({
  areas = [],
  highlightedArea,
  onAreaSelect,
  poster,
  activeModelId,
  activeTextureId,
  areaList,
  areaLabels = 'names',
  correctArea,
  textures = [],
  onTextureChange,
  models,
  ref,
}: ViewerSettings) {
  const { t } = useTranslation('viewer');
  // Another model drops the selection of the previous model's areas, as in the scene.
  const { setSelected, current } = useAreaSelection({ activeModelId, highlightedArea });
  const textureShown = offeringTexture(
    models.find((m) => m.id === activeModelId),
    activeTextureId,
  );
  useDropForGood(activeModelId, textureShown, setSelected);
  const { offered, choices, noNamedAreas } = specimen({
    areas,
    listHidden: areaList === 'hidden',
    offeredTexture: textureShown,
    textures,
    switching: !!onTextureChange,
  });
  const shownText = selectionTexture(current, areas, areaLabels, textureShown);
  const root = useRef<HTMLDivElement>(null);
  const focusList = () => root.current?.querySelector<HTMLInputElement>('[data-area-search]')?.focus();
  const choose = (area: ViewerArea | null) => {
    setSelected(area);
    onAreaSelect?.(area);
  };
  useImperativeHandle(
    ref,
    () => ({
      highlightArea(modelId, textureId, color) {
        if (modelId !== activeModelId) return false;
        const area = resolveArea(visibleAreas(areas, areaLabels), { modelId, textureId, color });
        if (!area) return false;
        setSelected(area);
        onAreaSelect?.(area);
        return true;
      },
      focusSelectedArea: () => Promise.resolve(false),
      takePicture: () => Promise.resolve({ error: 'no-model' as const }),
      showWholeModel() {
        setSelected(null);
        onAreaSelect?.(null);
      },
    }),
    [activeModelId, areas, areaLabels, onAreaSelect, setSelected],
  );
  return (
    <div ref={root} className={styles.viewer} data-viewer-state="fallback">
      <Notification tone="warning" live="polite" title={t('fallback.title')}>
        {areaList === 'hidden' ? t('fallback.bodyNoList') : t('fallback.body')}
      </Notification>
      {poster ? <img className={styles.poster} src={poster.src} alt={poster.alt} /> : null}
      {choices && onTextureChange ? (
        <TextureContent
          texture={{
            choices,
            activeId: activeTextureId ?? null,
            onSelect: onTextureChange,
            selectionReturnsTo: null,
          }}
        />
      ) : null}
      <AreasContent
        areas={offered.length > 0 ? { areas: offered, selected: current ?? null, onSelect: choose } : undefined}
        noNamedAreas={noNamedAreas}
      />
      <SelectionRow
        text={selectedText(current, shownText ? [] : offeredAreas(areas, textureShown), areaLabels, t)}
        color={current?.color}
        textureName={shownText}
        {...(areaList === 'hidden'
          ? {}
          : {
              onClear: () => {
                focusList();
                choose(null);
              },
            })}
        onFocusLost={focusList}
      />
      <CorrectAreaNote areas={areas} correctArea={correctArea} areaLabels={areaLabels} onModel={false} />
    </div>
  );
}
