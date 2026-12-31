import { useState, type ComponentType } from 'react';
import { Link, useParams, useResolvedPath } from 'react-router';
import { editorQuery, isApiError } from '@mish/api-client';
import { getGetQuizWithAnswersQueryKey, useGetQuizWithAnswers } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { useCreatedForm } from '@mish/ui/leave-guard';
import { usePageRetryFocus } from '@mish/ui/notification';
import { failureKind, FaultReference, StatePage } from '@mish/ui/page';
import { Skeleton } from '@mish/ui/skeleton';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import links from '../common/links.module.css';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { useProblemText } from '../common/problem';
import { QuizEditor, type ReloadResult } from './QuizEditor';

type PageProps = { Page: ComponentType<RemotePageProps> };

/**
 * Where the remote is mounted (`/quizzes`): the editor routes sit one level below it. The page gets only `Page` from
 * App.tsx, so the base comes from the router instead of a prop.
 */
const useBasePath = () => useResolvedPath('..').pathname.replace(/\/$/, '');

/**
 * `/quizzes/new` (teacher, guarded in App): a new quiz, saved as a draft or published (#90). `/quizzes/:quizId/edit`
 * (owner or admin, D1): the quiz with its key, as the author's own view. One page for both, so that the form which
 * creates a quiz can go on under its edit address.
 */
export function QuizEditorPage({ Page }: PageProps) {
  const { t } = useTranslation('quiz-editor');
  const viewer = useViewer();
  const problemText = useProblemText('quiz-editor');
  const basePath = useBasePath();
  const id = useParams()['quizId'];
  const quizId = id ?? '';
  // Only this editor reads the quiz with its answer key, so the query's own key is the editor's. The answers leave the
  // cache with the editor (#558). A quiz this form has just created is not read: the form has it.
  const form = useCreatedForm(id);
  const query = useGetQuizWithAnswers(quizId, {
    query: { ...editorQuery(getGetQuizWithAnswersQueryKey(quizId)), enabled: id !== undefined && !form.own },
  });
  // The version "Načíst aktuální verzi" read (#432): the editor it starts says so and takes the focus, as the button that
  // had it is gone with the old editor.
  const [reloadedVersion, setReloadedVersion] = useState<number | null>(null);
  const quiz = query.data;
  const status = query.isError && isApiError(query.error) ? query.error.status : 0;
  if (form.own && quiz) form.release();
  // #443: after a pressed "Zkusit znovu" that brought the data, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(quiz !== undefined, query.isError && !quiz);
  const reload = (): Promise<ReloadResult> =>
    query.refetch().then((result) => {
      if (result.isSuccess) setReloadedVersion(result.data.version ?? null);
      return result.isSuccess ? { loaded: true } : { loaded: false, error: result.error };
    });

  if (id === undefined || (form.own && !quiz))
    return <QuizEditor key={form.key} Page={Page} basePath={basePath} onCreated={form.setCreated} reload={reload} />;

  if (!quiz && status === 403) return <NotOwner Page={Page} to={hrefs.detail(basePath, quizId)} error={query.error} />;
  if (!quiz && [400, 404, 410].includes(status))
    return (
      <UnavailablePage
        Page={Page}
        error={query.error}
        focusHeading
        classes={{ primary: links.primaryLink, secondary: links.quietLink }}
        back={[{ to: hrefs.list(basePath), label: t('load.list') }]}
      />
    );
  if (!quiz && query.isError)
    return (
      <StatePage
        Page={Page}
        kind={failureKind(query.error)}
        title={t('load.error')}
        text={problemText(query.error)}
        alert
        actions={
          <Button
            variant="secondary"
            id={retryFocus.retryId}
            onPress={(event) => retryFocus.arm(event.target, query.refetch())}
          >
            {t('common.retry')}
          </Button>
        }
        reference={<FaultReference error={query.error} />}
      />
    );
  if (!quiz)
    return (
      <Page title={t('edit.title')}>
        <Skeleton label={t('load.loading')} rows={6} />
      </Page>
    );
  // The API decides; this only spares the teacher the form when it will refuse (a teacher edits their own quiz only).
  const own = quiz.ownerId != null && quiz.ownerId === viewer.user?.id;
  if (!(viewer.isAdmin || (own && viewer.isTeacher)))
    return <NotOwner Page={Page} to={hrefs.detail(basePath, quizId)} />;
  // A new version (after a conflict reload) starts the editor again from the server's data. A later save that is stored
  // gets a new version, so the notice of the reload belongs only to the version it read.
  return (
    <QuizEditor
      key={`${quiz.id}-${quiz.version}`}
      Page={Page}
      quiz={quiz}
      basePath={basePath}
      reloaded={reloadedVersion !== null && reloadedVersion === quiz.version}
      onCreated={form.setCreated}
      reload={reload}
    />
  );
}

function NotOwner({ Page, to, error }: PageProps & { to: string; error?: unknown }) {
  const { t } = useTranslation('quiz-editor');
  return (
    <StatePage
      Page={Page}
      kind="forbidden"
      title={t('load.notOwner.title')}
      focusHeading
      text={t('load.notOwner.text')}
      actions={
        <Link className={links.primaryLink} to={to}>
          {t('load.notOwner.back')}
        </Link>
      }
      reference={<FaultReference error={error} />}
    />
  );
}
