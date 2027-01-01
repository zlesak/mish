import { useCallback, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { Model } from '@mish/api-client/models';
import type { ModelViewerHandle, ViewerArea } from '@mish/3d-viewer';
import type { AreaRef, ChapterContent } from '@mish/content';
import { ContentView } from '@mish/content/react';
import { renderChapterImage } from '../common/ChapterImageById';
import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import { areaColorOf, shownAreaColor } from '../reader/areaColor';
import { ReaderColumns, useSceneSize } from '../reader/ReaderColumns';
import { Scene } from '../reader/Scene';
import { useAreaMarks } from '../reader/useAreaMarks';
import { readingSteps, subchapterCount, subchapterNumber } from '../reader/steps';
import { useStepArea } from '../reader/useStepArea';
import { STEP_CONTENT_ATTR } from '../reader/useChapterSearch';
import readerStyles from '../reader/Reader.module.css';
import { mainAreasToSave, type MainAreas } from './findings';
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
        introTitle: t('reader.progress.intro'),
        content,
        mainModelId: mainModelId ?? undefined,
        subchapterModels: Object.entries(subchapterModels).map(([headingBlockId, modelId]) => ({
          headingBlockId,
          modelId,
        })),
        mainAreas: mainAreasToSave(content, mainAreas ?? {}),
      }),
    [name, content, mainModelId, subchapterModels, mainAreas, t],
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
  const size = useSceneSize(step.id);
  const onAreaSelect = useCallback(
    (area: AreaRef, term?: Element) => {
      const color = areaColorOf(models, area);
      if (color === null) return;
      size.setCollapsed(false, term);
      viewerRef.current?.highlightArea(area.modelId, area.textureId, color);
    },
    [models, size],
  );
  const onViewerSelect = useStepArea({ step, models, shown, viewerRef });
  const marks = useAreaMarks(models, step.modelId, areas, onViewerSelect);
  const available = models.some((m) => m.id === step.modelId);
  const modelName = models.find((m) => m.id === step.modelId)?.name ?? undefined;

  const number = subchapterNumber(steps, current);
  const stepLabel = (s: (typeof steps)[number], i: number) =>
    s.id === null ? s.title : t('reader.progress.step', { number: subchapterNumber(steps, i)!, title: s.title });

  const text = (inline: ReactNode) => (
    <>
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
                  aria-label={stepLabel(s, i)}
                  title={stepLabel(s, i)}
                  onClick={() => setIndex(i)}
                />
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
      <p className={readerStyles.position}>
        <span className={readerStyles.current}>{step.title}</span>
        {number === null ? null : (
          <span>{t('reader.progress.position', { current: number, total: subchapterCount(steps) })}</span>
        )}
      </p>
      {inline}
      <div className={readerStyles.article} role="region" aria-label={t('reader.text', { title: step.title })}>
        {steps.map((s, i) => (
          <section key={s.id ?? 'intro'} hidden={i !== current} {...{ [STEP_CONTENT_ATTR]: i }}>
            <ContentView
              content={{ blocks: s.blocks }}
              renderImage={renderChapterImage}
              areaColor={areaColor}
              onAreaSelect={onAreaSelect}
              areaSelected={marks.selected}
              onNavigate={openInternalLink}
            />
          </section>
        ))}
      </div>
    </>
  );
  const scene = !step.modelId ? null : available ? (
    <Scene
      models={models}
      activeModelId={step.modelId}
      viewerRef={viewerRef}
      onAreas={onAreas}
      onAreaSelect={marks.onViewerSelect}
      areaCallouts
    />
  ) : (
    <Notification tone="info" title={t('reader.model.unavailable.title')}>
      {t('reader.model.unavailable.text')}
    </Notification>
  );

  return (
    <div className={styles.preview} data-preview="students">
      <Notification tone="info" title={t('editor.preview.note')} />
      <ReaderColumns
        text={text}
        scene={scene}
        notice={!available}
        title={modelName ? t('reader.model.title', { name: modelName }) : t('reader.model.untitled')}
        titleId={modelHeadingId}
        size={size}
      />
    </div>
  );
}
