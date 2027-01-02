// The public sample chapter (CH-078): the reader's text and model, read-only, for someone without an account. Only the
// public reads are asked: no progress, no quizzes, nothing recorded about learning, nothing stored in the browser.
import { useCallback, useId, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { toApiError } from '@mish/api-client';
import {
  getGetPublicSampleQueryKey,
  getGetPublicSampleStatusQueryKey,
  getGetPublicSampleStatusUrl,
  getGetPublicSampleUrl,
  type PublicSample,
  type PublicSampleStatus,
} from '@mish/api-client/chapters';
import type { ModelViewerHandle, ViewerArea } from '@mish/3d-viewer';
import type { AreaRef } from '@mish/content';
import type { ImageByIdProps } from '@mish/content/react';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { OriginLine } from '@mish/remote-kit/origin-line';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Button, linkButtonClass } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { useProblemText } from '../common/problem';
import { useViewer } from '../common/viewer';
import { renderImageCredit } from '../common/ChapterImageById';
import { areaColorOf, shownAreaColor } from '../reader/areaColor';
import { ReaderColumns, useSceneSize } from '../reader/ReaderColumns';
import { ReaderText, stepTarget } from '../reader/ReaderText';
import { Scene } from '../reader/Scene';
import { readingSteps, stepIndexOf, stepWithSection } from '../reader/steps';
import { useAreaMarks } from '../reader/useAreaMarks';
import { useStepArea } from '../reader/useStepArea';
import { SUBCHAPTER_PARAM } from '../routes';
import styles from '../reader/Reader.module.css';

/** The pictures of the sample need no token: a plain image of the public address. */
const renderImage = ({ imageId, className, width, height, alt }: ImageByIdProps) => (
  <img
    className={className}
    src={`/api/public-sample/images/${encodeURIComponent(imageId)}`}
    width={width}
    height={height}
    alt={alt}
    loading="lazy"
    decoding="async"
  />
);

/**
 * A plain request without a token, whoever reads: the generated hooks go through the session, which waits for a sign-in
 * when it has ended.
 */
async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, headers: { Accept: 'application/json, application/problem+json' } });
  if (!response.ok) throw await toApiError(response);
  return (await response.json()) as T;
}

const NO_AREAS = { modelId: '', areas: [] as readonly ViewerArea[] };

export default function PublicSamplePage(props: RemoteAppProps) {
  const { Page, NotFound } = props;
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  // Asked first: without a sample this page is the 404 page, and no request ends as an error.
  const status = useQuery({
    queryKey: getGetPublicSampleStatusQueryKey(),
    queryFn: ({ signal }) => read<PublicSampleStatus>(getGetPublicSampleStatusUrl(), signal),
    retry: false,
    staleTime: 0,
  });
  const sample = useQuery({
    queryKey: getGetPublicSampleQueryKey(),
    queryFn: ({ signal }) => read<PublicSample>(getGetPublicSampleUrl(), signal),
    enabled: status.data?.available === true,
    retry: false,
  });
  const failed = status.error ?? sample.error;

  // Taken back between the two requests: as if there had never been one.
  if (status.data?.available === false || (failed && (failed as { status?: number }).status === 404))
    return <NotFound />;
  if (failed && !sample.data)
    return (
      <StatePage
        Page={Page}
        kind={failureKind(failed)}
        title={t('sample.error')}
        text={problemText(failed)}
        alert
        actions={
          <>
            <Button onPress={() => void (status.error ? status.refetch() : sample.refetch())}>
              {t('common.retry')}
            </Button>
            <Link className={linkButtonClass('secondary')} to="/">
              {t('sample.home')}
            </Link>
          </>
        }
        error={failed}
      />
    );
  if (!sample.data)
    return (
      <Page title={t('sample.title')}>
        <Skeleton label={t('sample.loading')} rows={6} variant="text" />
      </Page>
    );
  return <Sample {...props} sample={sample.data} />;
}

function Sample({ Page, Waiting, sample }: RemoteAppProps & { sample: PublicSample }) {
  const { t } = useTranslation('chapters');
  const titleId = useId();
  const viewer = useViewer();
  const navigate = useNavigate();
  const { search, hash } = useLocation();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const name = sample.name.trim() || t('common.unnamed');
  const introTitle = t('reader.progress.intro');
  const steps = useMemo(
    () =>
      readingSteps({
        name,
        introTitle,
        content: sample.content as Parameters<typeof readingSteps>[0]['content'],
        mainModelId: sample.mainModelId,
        subchapterModels: sample.subchapterModels,
        mainAreas: sample.mainAreas,
      }),
    [name, introTitle, sample],
  );
  const current = stepIndexOf(steps, stepWithSection(steps, hash) ?? params.get(SUBCHAPTER_PARAM));
  const step = steps[current]!;
  const size = useSceneSize(step.id);
  const articleRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ModelViewerHandle>(null);

  // The viewer's shape of a model (`Model` of model.yaml, the parts it reads).
  const models = useMemo(
    () => sample.models.map((model) => ({ ...model, model: { id: model.fileId }, viewerFileId: null })),
    [sample.models],
  );
  const shownModel = sample.models.find((model) => model.id === step.modelId);
  const [shown, setShown] = useState<{ modelId: string; areas: readonly ViewerArea[] }>(NO_AREAS);
  const onAreas = useCallback((modelId: string, areas: readonly ViewerArea[]) => setShown({ modelId, areas }), []);
  const areas = useMemo(() => (shown.modelId === step.modelId ? shown.areas : []), [shown, step.modelId]);
  const onViewerSelect = useStepArea({ step, models, shown, viewerRef });
  const marks = useAreaMarks(models, step.modelId, areas, onViewerSelect);
  const areaColor = useCallback(
    (area: AreaRef) => shownAreaColor(models, { modelId: step.modelId, areas }, area),
    [areas, models, step.modelId],
  );
  const onAreaSelect = useCallback(
    (area: AreaRef, term?: Element) => {
      const color = areaColorOf(models, area);
      if (color === null) return;
      size.setCollapsed(false, term);
      viewerRef.current?.highlightArea(area.modelId, area.textureId, color);
    },
    [models, size],
  );
  const href = (index: number, target: string) => {
    const id = steps[index]!.id;
    return { search: id ? `?${SUBCHAPTER_PARAM}=${encodeURIComponent(id)}` : '', hash: `#${target}` };
  };
  const goTo = (index: number, options: { replace?: boolean; target?: string } = {}) =>
    void navigate(href(index, options.target ?? ''), { replace: options.replace ?? false });

  const scene = !step.modelId ? null : shownModel ? (
    <Scene
      {...(Waiting ? { Waiting } : {})}
      publicFiles
      models={models}
      activeModelId={step.modelId}
      viewerRef={viewerRef}
      onAreas={onAreas}
      onAreaSelect={marks.onViewerSelect}
    />
  ) : (
    <Notification tone="info" title={t('reader.model.unavailable.title')}>
      {t('reader.model.unavailable.text')}
    </Notification>
  );

  return (
    <Page
      title={name}
      sceneContent={(heading) => (
        <ReaderColumns
          text={(inline) => (
            <>
              <div className={styles.heading}>{heading}</div>
              <Notification
                tone="info"
                title={t('sample.note.title')}
                live="off"
                action={
                  viewer.status === 'anonymous' ? (
                    <Button variant="secondary" onPress={() => void viewer.signIn()}>
                      {t('signIn.button')}
                    </Button>
                  ) : undefined
                }
              >
                {t('sample.note.text')}
              </Notification>
              {sample.description ? <p className={styles.description}>{sample.description}</p> : null}
              <ReaderText
                steps={steps}
                current={current}
                goTo={goTo}
                reveal={(index) => goTo(index, { replace: true })}
                areas={areas}
                articleRef={articleRef}
                inline={inline}
                renderImage={renderImage}
                renderImageCredit={renderImageCredit}
                stepHref={(index) => {
                  const to = href(index, stepTarget(steps[index]!));
                  return `${to.search}${to.hash}`;
                }}
                // A link to other content opens its page, which asks for a sign-in and tells nothing about it.
                content={{
                  onNavigate: (to) => void navigate(to),
                  areaColor,
                  onAreaSelect,
                  areaSelected: marks.selected,
                }}
              />
              <OriginLine subject={shownModel?.name} origin={shownModel?.origin} />
            </>
          )}
          scene={scene}
          notice={Boolean(step.modelId) && !shownModel}
          title={shownModel ? t('reader.model.title', { name: shownModel.name }) : t('reader.model.untitled')}
          titleId={titleId}
          size={size}
        />
      )}
    />
  );
}
