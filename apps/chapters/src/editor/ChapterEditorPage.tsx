import { useMemo } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { editorQuery, editorQueryKey, isApiError } from '@mish/api-client';
import { getGetChapterQueryKey, useGetChapter } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { Notification, usePageRetryFocus } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { useProblemText } from '../common/problem';
import type { PublishChoice, PublishFailure } from '../access/publish-choice';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { ChapterEditor } from './ChapterEditor';

/** `/chapters/new` (teacher, guarded in App): a new chapter, saved as a draft or published (#25). */
export function ChapterCreatePage(props: RemoteAppProps) {
  return <ChapterEditor {...props} />;
}

/** `/chapters/:chapterId/edit` (teacher, guarded in App; only the owner or an admin may save, D1). */
export function ChapterEditPage(props: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  const { Page, NotFound, basePath } = props;
  const viewer = useViewer();
  const problemText = useProblemText();
  const chapterId = useParams().chapterId ?? '';
  const state = useLocation().state as {
    publishFailed?: boolean;
    version?: number;
    publishProblem?: string | null;
    publishChoice?: PublishChoice | null;
  } | null;
  const publishProblem = state?.publishProblem ?? null;
  const publishChoice = state?.publishChoice ?? null;
  const query = useGetChapter(chapterId, {
    query: editorQuery(editorQueryKey(getGetChapterQueryKey(chapterId))),
  });
  // What a refused publish left belongs to the version it refused, not to a later one (#575). Until that version is read,
  // the form still shows the one before.
  const failed = state?.publishFailed === true && (query.data?.version ?? 0) <= (state.version ?? 0);
  // One object per navigation (the form compares it to notice a new refusal).
  const publishFailed = useMemo<PublishFailure | undefined>(
    () => (failed ? { problem: publishProblem } : undefined),
    [failed, publishProblem],
  );
  // #443: after a pressed "Zkusit znovu" that brought the data, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.data !== undefined, query.isError && query.data === undefined);
  if (query.isError && isApiError(query.error) && [400, 403, 404, 410].includes(query.error.status))
    return <NotFound />;
  const chapter = query.data;
  if (!chapter)
    return (
      <Page title={t('editor.title.edit')}>
        {query.isError ? (
          <Notification
            tone="danger"
            title={t('editor.error')}
            action={
              <Button
                variant="secondary"
                id={retryFocus.retryId}
                onPress={(event) => retryFocus.arm(event.target, query.refetch())}
              >
                {t('common.retry')}
              </Button>
            }
          >
            {problemText(query.error)}
          </Notification>
        ) : (
          <Skeleton label={t('editor.loading')} rows={6} />
        )}
      </Page>
    );
  if (!viewer.canEdit(chapter))
    return (
      <Page title={t('editor.title.edit')}>
        <Notification tone="info" title={t('editor.notOwner.title')}>
          {t('editor.notOwner.text')} <Link to={hrefs.detail(basePath, chapterId)}>{t('editor.notOwner.back')}</Link>
        </Notification>
      </Page>
    );
  // A new version (after a conflict reload or a save) starts the editor again from the server's data.
  return (
    <ChapterEditor
      key={`${chapter.id}-${chapter.version}`}
      {...props}
      chapter={chapter}
      publishFailed={publishFailed}
      choice={publishChoice}
      reload={() => void query.refetch()}
    />
  );
}
