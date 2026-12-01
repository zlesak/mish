import { lazy, Suspense, useCallback, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { isApiError } from '@mish/api-client';
import { useGetChapter, type Chapter } from '@mish/api-client/chapters';
import { useListModelsByIds } from '@mish/api-client/models';
import type { ModelViewerHandle, ViewerArea } from '@mish/3d-viewer';
import type { AreaRef } from '@mish/content';
import { ContentView } from '@mish/content/react';
import { useChapterImages, withImageUrls } from '../common/useChapterImages';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { useViewer } from '../common/viewer';
import links from '../common/links.module.css';
import { hrefs, SUBCHAPTER_PARAM } from '../routes';
import { ChangeOwner } from './ChangeOwner';
import { Scene } from './Scene';
import { searchQuery } from './search';
import { readingSteps, stepIndexOf, type ReadingStep } from './steps';
import { STEP_CONTENT_ATTR, useChapterSearch } from './useChapterSearch';
import styles from './Reader.module.css';
import slot from '../SceneSlot.module.css';

/** Id of the subchapter text: the focus target after moving to another subchapter (URL fragment). */
const TEXT_ID = 'text-kapitoly';

// The search field of "Obsah kapitoly" (React Aria text field) loads when the panel first opens.
const TextField = lazy(() => import('@mish/ui/text-field').then((m) => ({ default: m.TextField })));
// "Ověřte si znalosti" (M3-10) is its own chunk, after the text: the reader's first load does not grow.
const QuizSection = lazy(() => import('./QuizSection'));

const NO_AREAS = { modelId: '', areas: [] as readonly ViewerArea[] };

/** A chapter that is not there for this reader: unknown, a draft for a student (D7), or a malformed id. */
const isMissing = (error: unknown) => isApiError(error) && [400, 403, 404, 410].includes(error.status);

/** `/chapters/:chapterId`: reading a chapter (#25, #48, #50, boards KDetail, KStavy, KDetailMobil). */
export function ChapterReaderPage(props: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  return (
    // Not the listing's title: every page has its own (#39), also before the chapter's name is known.
    <SignedIn Page={props.Page} title={t('reader.title')}>
      <Loader {...props} />
    </SignedIn>
  );
}

function Loader(props: RemoteAppProps) {
  const { Page, basePath } = props;
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const { chapterId = '' } = useParams();
  const query = useGetChapter(chapterId, {
    query: {
      // A missing chapter will not appear by asking again; an outage may pass.
      retry: (count, error) => !isMissing(error) && count < 2,
    },
  });

  if (query.isPending)
    return (
      <Page title={t('reader.title')}>
        <Skeleton label={t('reader.loading')} rows={6} variant="text" />
      </Page>
    );
  if (query.isError) {
    // No technical details (mishappfrontend#78): one page for "not there", the problem's catalogue text otherwise.
    const missing = isMissing(query.error);
    return (
      <Page title={t('reader.error.title')}>
        <div className={styles.error}>
          <p>{missing ? t('reader.error.missing') : problemText(query.error)}</p>
          <div className={styles.errorActions}>
            <Link className={styles.primaryLink} to={hrefs.list(basePath)}>
              {t('reader.backToList')}
            </Link>
            {missing ? null : (
              <Button variant="secondary" onPress={() => void query.refetch()}>
                {t('common.retry')}
              </Button>
            )}
          </div>
        </div>
      </Page>
    );
  }
  // Another chapter or a new version remounts the reader (its search ranges point into the rendered text).
  return (
    <Reading
      key={`${query.data.id}:${query.data.version}`}
      {...props}
      chapter={query.data}
      onChanged={() => void query.refetch()}
    />
  );
}

function Reading({ Page, basePath, chapter, onChanged }: RemoteAppProps & { chapter: Chapter; onChanged: () => void }) {
  const { t } = useTranslation('chapters');
  const tocId = useId();
  const problemText = useProblemText();
  const viewer = useViewer();
  const [params] = useSearchParams();
  // Name and description are plain text (DEVCR-M2-5 note): rendered as text, never as markup.
  const name = chapter.name?.trim() || t('common.unnamed');
  const steps = useMemo(
    () =>
      readingSteps({
        name,
        content: chapter.content as Parameters<typeof readingSteps>[0]['content'],
        mainModelId: chapter.mainModelId,
        subchapterModels: chapter.subchapterModels,
      }),
    [name, chapter.content, chapter.mainModelId, chapter.subchapterModels],
  );
  const current = stepIndexOf(steps, params.get(SUBCHAPTER_PARAM));
  const step = steps[current]!;
  // R58: images by id are fetched with the token and shown as blob: URLs.
  const images = useChapterImages(chapter.content as Parameters<typeof useChapterImages>[0]);
  const articleRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ModelViewerHandle>(null);
  const [tocOpen, setTocOpen] = useState(false);

  const navigate = useNavigate();
  /**
   * Shows step `index`: the subchapter goes into the URL (`?podkapitola=`, reload keeps it). With `focus` (or a
   * `target` heading) the URL also names the element to move to, and the shell's focus after navigation takes the
   * keyboard and screen reader there, as for any link to a fragment (otherwise it would go to the top of the page).
   */
  const goTo = useCallback(
    (index: number, options: { focus?: boolean; replace?: boolean; target?: string } = {}) => {
      const step = steps[index];
      if (!step) return;
      const next = new URLSearchParams(params);
      if (step.id) next.set(SUBCHAPTER_PARAM, step.id);
      else next.delete(SUBCHAPTER_PARAM);
      const hash = options.target ?? (options.focus ? TEXT_ID : '');
      void navigate(
        { search: `?${next.toString()}`, hash: hash ? `#${hash}` : '' },
        { replace: options.replace ?? false },
      );
    },
    [steps, params, navigate],
  );
  const reveal = useCallback((index: number) => goTo(index, { replace: true }), [goTo]);

  // Models of the chapter in one request (R25, MOD-014): a model the reader may not see (a draft for a student,
  // deleted) is left out of the answer and the viewer shows "Model teď není dostupný" for it.
  const modelIds = chapter.modelIds ?? [];
  const models = useListModelsByIds({ ids: [...modelIds] }, { query: { enabled: modelIds.length > 0 } });
  const modelName = models.data?.find((m) => m.id === step.modelId)?.name ?? undefined;
  // Areas of the model on screen, reported by the viewer's chunk (it parses the models' area CSV).
  const [shown, setShown] = useState<{ modelId: string; areas: readonly ViewerArea[] }>(NO_AREAS);
  const onAreas = useCallback((modelId: string, areas: readonly ViewerArea[]) => setShown({ modelId, areas }), []);
  const areas = useMemo(() => (shown.modelId === step.modelId ? shown.areas : []), [shown, step.modelId]);
  // The text re-renders with the step and the areas (area links): the search takes its ranges from it again.
  const found = useChapterSearch(articleRef, current, reveal, areas);
  const search = found.query;

  const isAreaAvailable = useCallback(
    (area: AreaRef) =>
      area.modelId === step.modelId &&
      areas.some((a) => a.textureId === area.textureId && a.color.toLowerCase() === area.color.toLowerCase()),
    [areas, step.modelId],
  );
  const onAreaSelect = useCallback(
    (area: AreaRef) => viewerRef.current?.highlightArea(area.modelId, area.textureId, area.color),
    [],
  );

  const query = searchQuery(search);
  const total = found.occurrences.length;
  const matchedSteps = found.perStep.size;
  const listed = steps
    .map((s, index) => ({ s, index }))
    .filter(({ s, index }) => !query || found.perStep.has(index) || searchQuery(s.title).includes(query));

  const stepLabel = (s: ReadingStep, index: number) => t('reader.progress.step', { number: index + 1, title: s.title });

  return (
    <Page
      title={name}
      // The editor for whoever may change the chapter (owner teacher, admin; D1) and, for an admin, the owner change
      // (M2-13). The API decides anyway.
      actions={
        (viewer.canManage(chapter) && chapter.id) || viewer.isAdmin ? (
          <>
            {viewer.canManage(chapter) && chapter.id ? (
              <Link className={links.quietLink} to={hrefs.edit(basePath, chapter.id)}>
                {t('reader.edit')}
              </Link>
            ) : null}
            {viewer.isAdmin ? <ChangeOwner chapter={chapter} isAdmin={viewer.isAdmin} onChanged={onChanged} /> : null}
          </>
        ) : undefined
      }
    >
      <div className={styles.reader}>
        {chapter.description ? <p className={styles.description}>{chapter.description}</p> : null}

        <div className={styles.progressBar}>
          {steps.length > 1 ? (
            <nav
              className={styles.progress}
              aria-label={t('reader.progress.label', { current: current + 1, total: steps.length })}
            >
              <ol className={styles.segments}>
                {steps.map((s, index) => (
                  <li key={s.id ?? 'intro'}>
                    <button
                      type="button"
                      className={styles.segment}
                      aria-current={index === current ? 'step' : undefined}
                      aria-label={stepLabel(s, index)}
                      title={stepLabel(s, index)}
                      onClick={() => goTo(index, { focus: true })}
                    />
                  </li>
                ))}
              </ol>
            </nav>
          ) : null}
          <Button
            variant="secondary"
            aria-expanded={tocOpen}
            aria-controls={tocId}
            onPress={() => setTocOpen((open) => !open)}
          >
            {tocOpen ? t('reader.toc.close') : t('reader.toc.open')}
          </Button>
          <p className={styles.position}>
            <span>{step.title}</span>
            <span>{t('reader.progress.position', { current: current + 1, total: steps.length })}</span>
          </p>

          <div id={tocId} className={styles.toc} hidden={!tocOpen}>
            <div className={styles.tocMain}>
              <div
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    if (event.shiftKey) found.previous();
                    else found.next();
                  }
                }}
              >
                {/* Loaded on the first opening of the panel: the closed panel costs the reader nothing (budget). */}
                {tocOpen ? (
                  <Suspense fallback={<div className={styles.fieldSlot} />}>
                    <TextField
                      type="search"
                      label={t('reader.search.label')}
                      placeholder={t('reader.search.placeholder')}
                      value={search}
                      onChange={found.setQuery}
                    />
                  </Suspense>
                ) : null}
              </div>
              <div className={styles.searchStatus}>
                <p role="status">
                  {!query
                    ? ''
                    : total === 0
                      ? t('reader.search.none', { query: search.trim() })
                      : found.active === null
                        ? t('reader.search.count', { query: search.trim(), count: total, steps: matchedSteps })
                        : t('reader.search.at', {
                            index: found.active + 1,
                            count: total,
                            step: (found.occurrences[found.active]?.step ?? 0) + 1,
                          })}
                </p>
                {total > 0 ? (
                  <div className={styles.searchButtons}>
                    <Button variant="quiet" onPress={found.previous}>
                      {t('reader.search.previous')}
                    </Button>
                    <Button variant="quiet" onPress={found.next}>
                      {t('reader.search.next')}
                    </Button>
                  </div>
                ) : null}
              </div>
              <ol className={styles.tocList} aria-label={t('reader.toc.list')}>
                {listed.map(({ s, index }) => {
                  const hits = found.perStep.get(index) ?? 0;
                  return (
                    <li key={s.id ?? 'intro'}>
                      <button
                        type="button"
                        className={styles.tocItem}
                        aria-current={index === current ? 'step' : undefined}
                        onClick={() => {
                          setTocOpen(false);
                          goTo(index, { focus: true });
                        }}
                      >
                        <span className={styles.tocNumber}>{index + 1}</span>
                        <span className={styles.tocTitle}>{s.title}</span>
                        {hits > 0 ? <span className={styles.hits}>{t('reader.toc.hits', { count: hits })}</span> : null}
                      </button>
                      {s.sections.length > 0 ? (
                        <ul className={styles.sections}>
                          {s.sections.map((section) => (
                            <li key={section.id}>
                              <a
                                className={styles.section}
                                href={`#content-${section.id}`}
                                onClick={(event) => {
                                  event.preventDefault();
                                  setTocOpen(false);
                                  goTo(index, { target: `content-${section.id}` });
                                }}
                              >
                                {section.title}
                              </a>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
              {query && listed.length === 0 ? <p className={styles.muted}>{t('reader.toc.noMatch')}</p> : null}
            </div>
          </div>
        </div>

        {/* Every step is rendered (search counts in all of them), only the current one is shown. */}
        <div
          id={TEXT_ID}
          ref={articleRef}
          className={styles.article}
          tabIndex={-1}
          aria-label={t('reader.text', { title: step.title })}
          role="region"
        >
          {steps.map((s, index) => (
            <section key={s.id ?? 'intro'} hidden={index !== current} {...{ [STEP_CONTENT_ATTR]: index }}>
              <ContentView
                content={{ blocks: withImageUrls(s.blocks, images.urls) }}
                isImageAllowed={images.isImageAllowed}
                isAreaAvailable={isAreaAvailable}
                onAreaSelect={onAreaSelect}
              />
            </section>
          ))}
        </div>

        {step.modelId ? (
          <section className={styles.model} aria-labelledby={`${tocId}-model`}>
            <h2 id={`${tocId}-model`} className={styles.modelTitle}>
              {modelName ? t('reader.model.title', { name: modelName }) : t('reader.model.untitled')}
            </h2>
            {models.isPending ? (
              // The viewer's box from the start, so the page does not jump when the scene comes (CLS, nfr.md).
              <div className={slot.slot}>
                <p role="status">{t('reader.model.loading')}</p>
              </div>
            ) : models.isError && !models.data ? (
              // The batch failed (outage, network): not "not available" (that says the model is gone), but an error
              // the reader can retry; the text stays readable (DEVCR-M2-8 MINOR 2).
              <Notification
                tone="danger"
                title={t('reader.model.error')}
                action={
                  <Button variant="secondary" onPress={() => void models.refetch()}>
                    {t('common.retry')}
                  </Button>
                }
              >
                {problemText(models.error)}
              </Notification>
            ) : !models.data?.some((m) => m.id === step.modelId) ? (
              // Left out of the batch answer: a draft for a student or deleted (#50, board KStavy). Said here, in
              // every browser (also without WebGL), and the viewer's code is not downloaded for nothing.
              <Notification tone="info" title={t('reader.model.unavailable.title')}>
                {t('reader.model.unavailable.text')}
              </Notification>
            ) : (
              <Scene models={models.data ?? []} activeModelId={step.modelId} viewerRef={viewerRef} onAreas={onAreas} />
            )}
          </section>
        ) : null}

        <nav className={styles.nextPrev} aria-label={t('reader.nav.label')}>
          {current > 0 ? (
            <Link
              className={styles.prev}
              to={`${hrefs.detail(basePath, chapter.id ?? '', steps[current - 1]!.id)}#${TEXT_ID}`}
            >
              <small>{t('reader.nav.previous')}</small>
              <b>{steps[current - 1]!.title}</b>
            </Link>
          ) : (
            <span />
          )}
          {current < steps.length - 1 ? (
            <Link
              className={styles.next}
              to={`${hrefs.detail(basePath, chapter.id ?? '', steps[current + 1]!.id)}#${TEXT_ID}`}
            >
              <small>{t('reader.nav.next')}</small>
              <b>{steps[current + 1]!.title}</b>
            </Link>
          ) : null}
        </nav>
        {chapter.id && chapter.state === 'published' ? (
          <Suspense fallback={null}>
            <QuizSection chapterId={chapter.id} />
          </Suspense>
        ) : null}
        <p className={styles.back}>
          <Link to={hrefs.list(basePath)}>{t('reader.backToList')}</Link>
        </p>
      </div>
    </Page>
  );
}
