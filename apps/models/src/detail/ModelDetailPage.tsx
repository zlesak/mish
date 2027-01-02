import { useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { isApiError, useDropGone } from '@mish/api-client';
import { useGetChapterPublicSample, useListChapters } from '@mish/api-client/chapters';
import {
  getGetModelQueryKey,
  getListModelsQueryKey,
  useGetModel,
  useGetModelUsage,
  type Model,
  type ModelUsage,
} from '@mish/api-client/models';
import { useListQuizzes } from '@mish/api-client/quizzes';
import { parseAreasCsv } from '@mish/model-files';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button, linkButtonClass } from '@mish/ui/button';
import { LazySection, lazyRetry, Notification, usePageRetryFocus } from '@mish/ui/notification';
import { OriginLine } from '@mish/remote-kit/origin-line';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { useOperation } from '../common/useOperation';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { ChangeOwner } from './ChangeOwner';
import { DetailActions } from './DetailActions';
import { DetailColumns } from './DetailColumns';
import columns from './DetailColumns.module.css';
import styles from './ModelDetail.module.css';

// The viewer and three load only here (nfr.md: 250 kB scene row, 600 kB route), never with the listing.
const Scene = lazyRetry(() => import('./Scene'));
const ProblemAreas = lazyRetry(() => import('./ProblemAreas')); // AN-5, for whoever manages the model
const SelectionHeatmap = lazyRetry(() => import('./SelectionHeatmap')); // PV-9 (#326), likewise

const AREAS_ID = 'model-problem-areas';
const SELECTIONS_ID = 'model-selections';
const USAGE_ID = 'model-usage-part';

/** Not there or not for this viewer (D7): one page for both. */
const isNotFound = (error: unknown) => isApiError(error) && [400, 403, 404, 410].includes(error.status);

/**
 * CH-078: the public sample shows this model when its chapter is among those that use it, so a stored change is public
 * at once. Any of those chapters answers which chapter the sample is.
 */
function PublicSampleNote({ chapterIds }: { chapterIds: readonly string[] }) {
  const { t } = useTranslation('models');
  const mark = useGetChapterPublicSample(chapterIds[0]!, { query: { retry: false } });
  const current = mark.data?.current;
  return current && chapterIds.includes(current.chapterId) ? (
    <Notification tone="info" title={t('detail.publicSample.title')} live="off">
      {t('detail.publicSample.text', { name: current.name })}
    </Notification>
  ) : null;
}

/** `/models/:modelId`: the model with its 3D scene, textures, areas and where it is used (#23, #46, board MDetail). */
export function ModelDetailPage(props: RemoteAppProps) {
  const { t } = useTranslation('models');
  return (
    <SignedIn Page={props.Page} title={t('detail.title')}>
      <Detail {...props} />
    </SignedIn>
  );
}

function Detail({ Page, basePath, events, Waiting }: RemoteAppProps) {
  const { t } = useTranslation('models');
  const format = useFormat();
  const viewer = useViewer();
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const modelId = useParams().modelId ?? '';
  // #1001: a link to one area of the model ("Prohlédněte si oblast …").
  const areaName = useSearchParams()[0].get('area');
  const query = useGetModel(modelId);
  const model = query.data;
  const manage = model ? viewer.canManage(model) : false;
  const seesUsage = viewer.isTeacher || viewer.isAdmin;
  const usage = useGetModelUsage(modelId, { query: { enabled: !!model && seesUsage } });
  // #1001: a reader without the usage is shown the chapters with this model; the list holds only those they may open.
  const chapters = useListChapters(
    { modelId: [modelId], size: 20, sortBy: 'name', sortDir: 'asc' },
    { query: { enabled: !!model && !seesUsage } },
  );
  // #1020: and the quizzes with a question on it, likewise only those they may open. The list of quizzes has no
  // filter by a model to link to, so the most one read holds is asked for at once.
  const quizzes = useListQuizzes(
    { modelId: [modelId], size: 100, sortBy: 'name', sortDir: 'asc' },
    { query: { enabled: !!model && !seesUsage } },
  );
  // A model deleted meanwhile stays in `data` beside the error.
  const gone = query.isError && isNotFound(query.error);
  const processingId = !gone && model?.processingState === 'processing' ? model.processingOperationId : null;
  const processing = useOperation(
    processingId,
    () => void query.refetch(),
    // A slow read is not cut off by the next one.
    () => void query.refetch({ cancelRefetch: false }),
  );

  // #443: after a pressed "Zkusit znovu" the keyboard goes to the page's h1, or back to the button when it fails again.
  const retryFocus = usePageRetryFocus(model !== undefined, query.isError && !model);

  // #638: a later read that fails keeps the loaded model, unless the viewer may not read it any more. Once said to be
  // gone, a later outage must not show the old copy again.
  useDropGone(query.queryKey, gone);

  if (gone)
    return (
      <UnavailablePage
        Page={Page}
        error={query.error}
        focusHeading
        classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
        back={[{ to: hrefs.list(basePath), label: t('detail.backToList') }]}
      />
    );
  if (!model) {
    if (!query.isError) {
      return (
        // The scene's place from the first paint (CLS <= 0.1, nfr.md): the same layout as the loaded page.
        <Page
          title={t('detail.title')}
          sceneContent={(heading) => (
            <DetailColumns head={heading} scene={<div className={columns.slot} data-scene-slot aria-hidden="true" />}>
              <Skeleton label={t('detail.loading')} rows={4} />
            </DetailColumns>
          )}
        />
      );
    }
    return (
      <StatePage
        Page={Page}
        kind={failureKind(query.error)}
        title={t('detail.error')}
        text={problemText(query.error)}
        alert
        actions={
          <Button id={retryFocus.retryId} onPress={(event) => retryFocus.arm(event.target, query.refetch())}>
            {t('common.retry')}
          </Button>
        }
        error={query.error}
      />
    );
  }

  const name = model.name ?? t('common.unnamed');
  const textures = (model.mainTexture ? 1 : 0) + (model.otherTextures?.length ?? 0);
  const areas = (model.otherTextures ?? []).reduce(
    (sum, texture) => sum + parseAreasCsv(texture.csvContent ?? '').areas.length,
    0,
  );
  const processingFailed = processing?.state === 'failed';
  // #1058: a link may name an area the model has no more (a newer version, a removed texture).
  const areaGone =
    !!areaName &&
    !(model.otherTextures ?? []).some(
      (texture) =>
        texture.textureFileId && parseAreasCsv(texture.csvContent ?? '').areas.some((area) => area.name === areaName),
    );

  const actions =
    manage || viewer.isAdmin ? (
      <ModelActions
        model={model}
        basePath={basePath}
        manage={manage}
        isAdmin={viewer.isAdmin}
        usage={usage.data}
        onChanged={(next: Model | null) => {
          events.emit('content:changed', { kind: 'model', id: modelId });
          queryClient.removeQueries({ queryKey: getListModelsQueryKey(), type: 'inactive' });
          if (next) {
            // #559: the answer is the model as the page reads it; the old copy does not wait for the read.
            queryClient.setQueryData(getGetModelQueryKey(modelId), next);
            void query.refetch();
          }
        }}
      />
    ) : null;

  return (
    <Page
      title={name}
      sceneContent={(heading) => (
        <DetailColumns
          head={
            <>
              <nav aria-label={t('detail.breadcrumb')} className={styles.crumbs}>
                <Link to={hrefs.list(basePath)}>{t('page.title')}</Link>
              </nav>
              {heading}
              <p className={styles.meta}>
                {seesUsage ? (
                  <StatusBadge
                    tone={model.state === 'published' ? 'success' : 'neutral'}
                    label={model.state === 'published' ? t('state.published') : t('state.draft')}
                  />
                ) : null}
                <span>{t('detail.summary', { textures, areas })}</span>
                {model.ownerName || (seesUsage && model.ownerId && model.ownerName === null) ? (
                  <span className={styles.person}>
                    {t('detail.owner', { name: model.ownerName ?? t('list.meta.unknownOwner') })}
                  </span>
                ) : null}
                {model.creatorName && model.creatorId !== model.ownerId ? (
                  <span className={styles.person}>{t('detail.creator', { name: model.creatorName })}</span>
                ) : null}
                {model.updated ? <span>{t('detail.updated', { date: format.date(model.updated) })}</span> : null}
              </p>
              <OriginLine origin={model.origin} />

              {actions}

              {model.state === 'published' && usage.data?.chapters.length ? (
                <PublicSampleNote chapterIds={usage.data.chapters.map((chapter) => chapter.id)} />
              ) : null}

              {areaGone ? <Notification tone="info" title={t('detail.areaGone', { area: areaName })} /> : null}

              {processingId ? (
                processingFailed ? (
                  <Notification tone="danger" title={t('detail.processingFailed')}>
                    {problemText(processing?.error)}{' '}
                    {manage ? <Link to={hrefs.edit(basePath, modelId)}>{t('detail.fixFiles')}</Link> : null}
                  </Notification>
                ) : (
                  <Notification tone="info" title={t('detail.processing')}>
                    {manage ? t('detail.processingText') : t('detail.processingTextReader')}
                  </Notification>
                )
              ) : null}

              {/* The model works with its old files; a running replacement says what happens to the next ones. */}
              {manage && !processingId && model.replacementError ? (
                <Notification tone="warning" title={t('detail.replacementFailed')}>
                  {t('detail.replacementKept')} {problemText(model.replacementError)}{' '}
                  <Link to={hrefs.edit(basePath, modelId)}>{t('detail.uploadAgain')}</Link>
                </Notification>
              ) : null}

              {/* The warning of the last processing is the owner's (and the administrator's): the model works, only slower. */}
              {(manage || viewer.isAdmin) && model.conversionWarning ? (
                <Notification tone="warning" title={t('detail.conversionWarning')}>
                  {problemText(model.conversionWarning)}
                </Notification>
              ) : null}
            </>
          }
          scene={
            model.model?.id ? (
              <LazySection
                name={t('detail.parts.scene')}
                fallback={
                  <div className={columns.slot} data-scene-slot>
                    {/* #825: the shell's wait says when it takes long and offers a reload. */}
                    {Waiting ? (
                      <Waiting label={t('detail.sceneLoading')} />
                    ) : (
                      <p role="status">{t('detail.sceneLoading')}</p>
                    )}
                  </div>
                }
              >
                <Scene model={model} areaName={areaName} />
              </LazySection>
            ) : null
          }
        >
          {manage ? <Jumps usage={seesUsage} /> : null}
          {model.studentDescription ? (
            <section aria-labelledby="model-description" className={styles.section}>
              <h2 id="model-description" className={styles.h2}>
                {t('detail.description')}
              </h2>
              <p className={styles.text}>{model.studentDescription}</p>
            </section>
          ) : null}

          {manage ? (
            <>
              <div id={AREAS_ID} tabIndex={-1}>
                <LazySection name={t('detail.parts.problemAreas')}>
                  <ProblemAreas modelId={modelId} />
                </LazySection>
              </div>
              <div id={SELECTIONS_ID} tabIndex={-1}>
                <LazySection name={t('detail.parts.heatmap')}>
                  <SelectionHeatmap model={model} />
                </LazySection>
              </div>
            </>
          ) : null}
          {!seesUsage && chapters.data?.elements.length ? (
            <section aria-labelledby="model-chapters" className={styles.section}>
              <h2 id="model-chapters" className={styles.h2}>
                {t('detail.chapters')}
              </h2>
              <ul className={styles.usage}>
                {chapters.data.elements.map((chapter) => (
                  <li key={chapter.id}>
                    <a href={`/chapters/${encodeURIComponent(chapter.id ?? '')}`}>{chapter.name}</a>
                  </li>
                ))}
              </ul>
              {chapters.data.total > chapters.data.elements.length ? (
                // The list of chapters filters by the model and holds only what the reader may open.
                <a href={`/chapters?model=${encodeURIComponent(modelId)}`}>
                  {t('detail.allChapters', { count: chapters.data.total })}
                </a>
              ) : null}
            </section>
          ) : null}
          {!seesUsage && quizzes.data?.elements.length ? (
            <section aria-labelledby="model-quizzes" className={styles.section}>
              <h2 id="model-quizzes" className={styles.h2}>
                {t('detail.quizzes')}
              </h2>
              <ul className={styles.usage}>
                {quizzes.data.elements.map((quiz) => (
                  <li key={quiz.id}>
                    <a href={`/quizzes/${encodeURIComponent(quiz.id ?? '')}`}>{quiz.name}</a>
                  </li>
                ))}
              </ul>
              {quizzes.data.total > quizzes.data.elements.length ? (
                <p className={styles.hint}>
                  {t('detail.quizzesShown', { shown: quizzes.data.elements.length, count: quizzes.data.total })}
                </p>
              ) : null}
            </section>
          ) : null}
          {seesUsage ? (
            <section id={USAGE_ID} tabIndex={-1} aria-labelledby="model-usage" className={styles.section}>
              <h2 id="model-usage" className={styles.h2}>
                {t('detail.usage.title')}
              </h2>
              {usage.data ? (
                usage.data.chapters.length === 0 && usage.data.quizzes.length === 0 ? (
                  <p className={styles.text}>{t('detail.usage.none')}</p>
                ) : (
                  <ul className={styles.usage}>
                    {usage.data.chapters.map((chapter) => (
                      <li key={`c-${chapter.id}`}>
                        <span className={styles.kind}>{t('detail.usage.chapter')}</span>{' '}
                        <a href={`/chapters/${encodeURIComponent(chapter.id)}`}>
                          {chapter.name ?? t('detail.usage.unnamedChapter', { id: chapter.id })}
                        </a>{' '}
                        {chapter.state === 'draft' ? <StatusBadge tone="neutral" label={t('state.draft')} /> : null}
                      </li>
                    ))}
                    {usage.data.quizzes.map((quiz) => (
                      <li key={`q-${quiz.id}`}>
                        <span className={styles.kind}>{t('detail.usage.quiz')}</span>{' '}
                        <a href={`/quizzes/${encodeURIComponent(quiz.id)}`}>
                          {quiz.name ?? t('detail.usage.unnamedQuiz', { id: quiz.id })}
                        </a>
                      </li>
                    ))}
                  </ul>
                )
              ) : usage.isError ? (
                <p className={styles.text}>{problemText(usage.error)}</p>
              ) : (
                <Skeleton label={t('detail.usage.loading')} rows={1} variant="text" />
              )}
              {usage.data && usage.data.hiddenQuizzes > 0 ? (
                <p className={styles.hint}>{t('detail.usage.hidden', { count: usage.data.hiddenQuizzes })}</p>
              ) : null}
              <p className={styles.hint}>{t('detail.usage.hint')}</p>
            </section>
          ) : null}
        </DetailColumns>
      )}
    />
  );
}

/** The way from the top of the panel to what stands further down in it (#995). */
function Jumps({ usage }: { usage: boolean }) {
  const { t } = useTranslation('models');
  const go = (id: string) => {
    const part = document.getElementById(id);
    part?.scrollIntoView({ block: 'start' });
    part?.focus({ preventScroll: true });
  };
  return (
    <nav aria-label={t('detail.jump.label')} className={styles.jumps}>
      <Button variant="quiet" onPress={() => go(AREAS_ID)}>
        {t('detail.jump.areas')}
      </Button>
      <Button variant="quiet" onPress={() => go(SELECTIONS_ID)}>
        {t('detail.jump.selections')}
      </Button>
      {usage ? (
        <Button variant="quiet" onPress={() => go(USAGE_ID)}>
          {t('detail.usage.title')}
        </Button>
      ) : null}
    </nav>
  );
}

/** The page actions: the model's own for whoever manages it, and the administrator's owner change (#113). */
function ModelActions({
  model,
  basePath,
  manage,
  isAdmin,
  usage,
  onChanged,
}: {
  model: Model;
  basePath: string;
  manage: boolean;
  isAdmin: boolean;
  usage: ModelUsage | undefined;
  onChanged: (model: Model | null) => void;
}) {
  const owner = <ChangeOwner model={model} isAdmin={isAdmin} onChanged={() => onChanged(model)} />;
  return manage ? (
    <DetailActions key={model.id} model={model} basePath={basePath} usage={usage} onChanged={onChanged} extra={owner} />
  ) : (
    <div className={styles.actions}>{owner}</div>
  );
}
