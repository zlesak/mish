import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { Model } from '@mish/api-client/models';
import type { ModelViewerHandle, ViewerArea } from '@mish/3d-viewer';
import type { AreaRef, ChapterContent } from '@mish/content';
import { ContentView } from '@mish/content/react';
import { renderChapterImage } from '../common/ChapterImageById';
import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import { areaColorOf, shownAreaColor } from '../reader/areaColor';
import { Scene } from '../reader/Scene';
import { readingSteps } from '../reader/steps';
import { STEP_CONTENT_ATTR } from '../reader/useChapterSearch';
import readerStyles from '../reader/Reader.module.css';
import { areaAt, type MainAreas } from './findings';
import styles from './Editor.module.css';

export interface StudentPreviewProps {
  name: string;
  description: string;
  /** The sanitized document (`parseContent`), as the server would store it. */
  content: ChapterContent;
  mainModelId: string | null;
  subchapterModels: Readonly<Record<string, string>>;
  mainAreas?: MainAreas;
  models: readonly Model[];
}

const NO_AREAS = { modelId: '', areas: [] as readonly ViewerArea[] };

/**
 * "Náhled pro studenty" (#25, board KEditor): the unsaved chapter through the reader's own pieces (reading steps from
 * the outline, the content renderer of @mish/content/react, the same scene), so the teacher sees the DOM a student
 * will get (a test compares the step texts of both). Moving between subchapters stays inside the preview: the URL is
 * the editor's and nothing is saved.
 */
export function StudentPreview({
  name,
  description,
  content,
  mainModelId,
  subchapterModels,
  mainAreas,
  models,
}: StudentPreviewProps) {
  const { t } = useTranslation('chapters');
  const modelHeadingId = useId();
  const navigate = useNavigate();
  // #234: an internal link goes through the router, as in the reader (a plain <a> would reload the whole page).
  const openInternalLink = useCallback((href: string) => void navigate(href), [navigate]);
  const steps = useMemo(
    () =>
      readingSteps({
        name: name.trim() || t('common.unnamed'),
        content,
        mainModelId: mainModelId ?? undefined,
        subchapterModels: Object.entries(subchapterModels).map(([headingBlockId, modelId]) => ({
          headingBlockId,
          modelId,
        })),
      }),
    [name, content, mainModelId, subchapterModels, t],
  );
  // R58: images by id are fetched with the token and shown as blob: URLs.
  const [index, setIndex] = useState(0);
  const current = Math.min(index, steps.length - 1);
  const step = steps[current]!;
  const viewerRef = useRef<ModelViewerHandle>(null);
  const [shown, setShown] = useState(NO_AREAS);
  const onAreas = useCallback((modelId: string, areas: readonly ViewerArea[]) => setShown({ modelId, areas }), []);
  const areas = shown.modelId === step.modelId ? shown.areas : NO_AREAS.areas;
  // CH-037: the link names the area by id; its colour comes from the served model's areas.
  const areaColor = useCallback(
    (area: AreaRef) => shownAreaColor(models, { modelId: step.modelId, areas }, area),
    [areas, models, step.modelId],
  );
  const onAreaSelect = useCallback(
    (area: AreaRef) => {
      const color = areaColorOf(models, area);
      if (color !== null) viewerRef.current?.highlightArea(area.modelId, area.textureId, color);
    },
    [models],
  );
  // CH-050: once the model of the step shows its areas, it turns to the step's main area.
  const main = areaAt(mainAreas, step.id ?? '');
  const mainColor =
    main && step.modelId
      ? shownAreaColor(models, { modelId: step.modelId, areas }, { modelId: step.modelId, ...main })
      : null;
  useEffect(() => {
    if (mainColor !== null) viewerRef.current?.highlightArea(step.modelId!, main!.textureId, mainColor);
  }, [step.id, step.modelId, main, mainColor]);
  const available = models.some((m) => m.id === step.modelId);
  const modelName = models.find((m) => m.id === step.modelId)?.name ?? undefined;

  return (
    <div className={styles.preview} data-preview="students">
      <Notification tone="info" title={t('editor.preview.note')} />
      {description.trim() ? <p className={readerStyles.description}>{description.trim()}</p> : null}
      {steps.length > 1 ? (
        <nav aria-label={t('editor.preview.steps')}>
          <ol className={readerStyles.segments}>
            {steps.map((s, i) => (
              <li key={s.id ?? 'intro'}>
                <button
                  type="button"
                  className={readerStyles.segment}
                  aria-current={i === current ? 'step' : undefined}
                  aria-label={t('reader.progress.step', { number: i + 1, title: s.title })}
                  title={t('reader.progress.step', { number: i + 1, title: s.title })}
                  onClick={() => setIndex(i)}
                />
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
      <p className={readerStyles.position}>
        <span>{step.title}</span>
        <span>{t('reader.progress.position', { current: current + 1, total: steps.length })}</span>
      </p>
      <div className={readerStyles.article} role="region" aria-label={t('reader.text', { title: step.title })}>
        {steps.map((s, i) => (
          <section key={s.id ?? 'intro'} hidden={i !== current} {...{ [STEP_CONTENT_ATTR]: i }}>
            <ContentView
              content={{ blocks: s.blocks }}
              renderImage={renderChapterImage}
              areaColor={areaColor}
              onAreaSelect={onAreaSelect}
              onNavigate={openInternalLink}
            />
          </section>
        ))}
      </div>
      {step.modelId ? (
        <section className={readerStyles.model} aria-labelledby={modelHeadingId}>
          <h2 id={modelHeadingId} className={readerStyles.modelTitle}>
            {modelName ? t('reader.model.title', { name: modelName }) : t('reader.model.untitled')}
          </h2>
          {available ? (
            <Scene models={models} activeModelId={step.modelId} viewerRef={viewerRef} onAreas={onAreas} areaCallouts />
          ) : (
            <Notification tone="info" title={t('reader.model.unavailable.title')}>
              {t('reader.model.unavailable.text')}
            </Notification>
          )}
        </section>
      ) : null}
    </div>
  );
}
