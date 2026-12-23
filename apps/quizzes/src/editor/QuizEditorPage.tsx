import { useState, type ComponentType } from 'react';
import { Link, useLocation, useParams, useResolvedPath } from 'react-router';
import { editorQuery, isApiError } from '@mish/api-client';
import { getGetQuizWithAnswersQueryKey, useGetQuizWithAnswers } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { Notification, usePageRetryFocus } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import type { EditorFinding } from './check';
import { useProblemText } from '../common/problem';
import { QuizEditor, type ReloadResult } from './QuizEditor';

type PageProps = { Page: ComponentType<RemotePageProps> };

/**
 * Where the remote is mounted (`/quizzes`): the editor routes sit one level below it. The page gets only `Page` from
 * App.tsx, so the base comes from the router instead of a prop.
 */
const useBasePath = () => useResolvedPath('..').pathname.replace(/\/$/, '');

/** `/quizzes/new` (teacher, guarded in App): a new quiz, saved as a draft or published (#90). */
export function QuizCreatePage({ Page }: PageProps) {
  return <QuizEditor Page={Page} basePath={useBasePath()} />;
}

/** `/quizzes/:quizId/edit` (owner or admin, D1): the quiz with its key, as the author's own view. */
export function QuizEditPage({ Page }: PageProps) {
  const { t } = useTranslation('quiz-editor');
  const viewer = useViewer();
  const problemText = useProblemText('quiz-editor');
  const basePath = useBasePath();
  const quizId = useParams()['quizId'] ?? '';
  const state = useLocation().state as {
    publishFailed?: boolean;
    version?: number;
    findings?: EditorFinding[];
  } | null;
  // Only this editor reads the quiz with its answer key, so the query's own key is the editor's. The answers leave the
  // cache with the editor, also the copy QuizEditor stores after a failed publish (#558).
  const query = useGetQuizWithAnswers(quizId, { query: editorQuery(getGetQuizWithAnswersQueryKey(quizId)) });
  // The version "Načíst aktuální verzi" read (#432): the editor it starts says so and takes the focus, as the button that
  // had it is gone with the old editor.
  const [reloadedVersion, setReloadedVersion] = useState<number | null>(null);
  const quiz = query.data;
  const status = query.isError && isApiError(query.error) ? query.error.status : 0;
  // #443: after a pressed "Zkusit znovu" that brought the data, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(quiz !== undefined, query.isError && !quiz);

  if (!quiz && status === 403) return <NotOwner Page={Page} to={hrefs.detail(basePath, quizId)} />;
  if (!quiz)
    return (
      <Page title={t('edit.title')}>
        {query.isError ? (
          <Notification
            tone="danger"
            title={t('load.error')}
            action={
              [400, 404, 410].includes(status) ? (
                <Link to={hrefs.list(basePath)}>{t('load.list')}</Link>
              ) : (
                <Button
                  variant="secondary"
                  id={retryFocus.retryId}
                  onPress={(event) => retryFocus.arm(event.target, query.refetch())}
                >
                  {t('common.retry')}
                </Button>
              )
            }
          >
            {problemText(query.error)}
          </Notification>
        ) : (
          <Skeleton label={t('load.loading')} rows={6} />
        )}
      </Page>
    );
  // The API decides; this only spares the teacher the form when it will refuse (a teacher edits their own quiz only).
  const own = quiz.ownerId != null && quiz.ownerId === viewer.user?.id;
  if (!(viewer.isAdmin || (own && viewer.isTeacher)))
    return <NotOwner Page={Page} to={hrefs.detail(basePath, quizId)} />;
  // A new version (after a conflict reload, or a save whose publish failed) starts the editor again from the server's data.
  // A later save that is stored gets a new version, so the notice of the reload belongs only to the version it read. What a
  // failed publish left (its notice and findings) belongs to the version it refused (#575).
  const left = state?.version === quiz.version ? state : null;
  const reloaded = reloadedVersion !== null && reloadedVersion === quiz.version;
  return (
    <QuizEditor
      key={`${quiz.id}-${quiz.version}`}
      Page={Page}
      quiz={quiz}
      basePath={basePath}
      publishFailed={left?.publishFailed === true}
      initialFindings={left?.findings ?? []}
      reloaded={reloaded}
      reload={(): Promise<ReloadResult> =>
        query.refetch().then((result) => {
          if (result.isSuccess) setReloadedVersion(result.data.version ?? null);
          return result.isSuccess ? { loaded: true } : { loaded: false, error: result.error };
        })
      }
    />
  );
}

function NotOwner({ Page, to }: PageProps & { to: string }) {
  const { t } = useTranslation('quiz-editor');
  return (
    <Page title={t('edit.title')}>
      <Notification tone="info" title={t('load.notOwner.title')}>
        {t('load.notOwner.text')} <Link to={to}>{t('load.notOwner.back')}</Link>
      </Notification>
    </Page>
  );
}
