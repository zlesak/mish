import { lazy, Suspense, type ReactNode } from 'react';
import { Route, Routes, useParams } from 'react-router';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Skeleton } from '@mish/ui/skeleton';
import { routes } from './routes';
import { SignedIn } from './common/SignedIn';
import { useViewer } from './common/viewer';

// Every page is a chunk of its own, so a route downloads only its page (nfr.md budgets: the listing never carries the
// editor or the player). Each directory belongs to one item: list/ and detail/ M3-7, editor/ M3-8, player/ and result/
// M3-9, results/ and overview/ M3-10; App.tsx and routes.ts stay M3-7's.
const QuizList = lazy(() => import('./list/QuizList').then((m) => ({ default: m.QuizList })));
const QuizDetail = lazy(() => import('./detail/QuizDetail').then((m) => ({ default: m.QuizDetail })));
const QuizEditorPage = lazy(() => import('./editor/QuizEditorPage').then((m) => ({ default: m.QuizEditorPage })));
const QuizPlayerPage = lazy(() => import('./player/QuizPlayerPage').then((m) => ({ default: m.QuizPlayerPage })));
const QuizResultPage = lazy(() => import('./result/QuizResultPage').then((m) => ({ default: m.QuizResultPage })));
const MyResultsPage = lazy(() => import('./results/MyResultsPage').then((m) => ({ default: m.MyResultsPage })));
const QuizOverviewPage = lazy(() =>
  import('./overview/QuizOverviewPage').then((m) => ({ default: m.QuizOverviewPage })),
);

/** While a page's chunk loads: the shell's template with a neutral title, so there is always one h1. */
function Loading({ Page, Waiting = Skeleton }: RemoteAppProps) {
  const { t } = useTranslation('quizzes');
  return (
    <Page title={t('page.title')}>
      <Waiting label={t('common.loading')} />
    </Page>
  );
}

/**
 * The edit route admits a teacher or an admin (an admin has no teacher role, D2), and the page decides per quiz
 * whether the user may edit it. Anyone else (anonymous, student) meets the shell's teacher guard: sign-in or the 403
 * page, before the editor's code downloads. Creating stays teacher-only. One guard for both routes, and the same tree
 * for a teacher on either, so that the form is not started again when a new quiz takes its edit address.
 */
function EditorGuard({ RequireRole, children }: RemoteAppProps & { children: ReactNode }) {
  const viewer = useViewer();
  const { quizId } = useParams();
  // An admin without the teacher role passes by the role they have: the guard's notice after an expired session stays.
  const adminOnly = quizId && viewer.status === 'signed-in' && viewer.isAdmin && !viewer.isTeacher;
  return <RequireRole role={adminOnly ? 'admin' : routes.edit.role}>{children}</RequireRole>;
}

/** The overview admits the quiz's owner teacher or an admin (R49: an admin reads every result); the API decides per quiz. */
function OverviewGuard({ RequireRole, children }: RemoteAppProps & { children: ReactNode }) {
  const viewer = useViewer();
  const admin = viewer.status === 'signed-in' && viewer.isAdmin;
  return <RequireRole role={admin ? 'admin' : routes.overview.role}>{children}</RequireRole>;
}

/**
 * MF-03: the one expose of the remote; routes are relative to the base path the shell mounted it under, and any other
 * path is the shell's 404 page.
 */
export default function QuizzesApp(props: RemoteAppProps) {
  const { NotFound, Page, RequireRole } = props;
  const { t } = useTranslation('quizzes');
  // Quizzes are for signed-in users (anonymous may read nothing): an anonymous visitor gets the sign-in notice under the
  // title of the page asked for (the sweep requires a unique title per route); these titles live in this namespace so
  // a route never downloads another page's catalog just for the notice.
  const lazyPage = (page: ReactNode, title = t('page.title')) => (
    <SignedIn Page={Page} title={title}>
      <Suspense fallback={<Loading {...props} />}>{page}</Suspense>
    </SignedIn>
  );
  const editor = <EditorGuard {...props}>{lazyPage(<QuizEditorPage Page={Page} />)}</EditorGuard>;
  return (
    <div data-remote="quizzes" data-base-path={props.basePath}>
      <Routes>
        <Route index element={lazyPage(<QuizList Page={Page} basePath={props.basePath} />)} />
        {/* Role guards sit outside the lazy page: a student is turned away before the editor's code downloads. */}
        <Route path={routes.create.path} element={editor} />
        <Route path={routes.edit.path} element={editor} />
        <Route
          path={routes.overview.path}
          element={
            <OverviewGuard {...props}>
              {lazyPage(<QuizOverviewPage Page={Page} basePath={props.basePath} />)}
            </OverviewGuard>
          }
        />
        {/* Any signed-in user: the guard is there for its notice after the re-login dialog was closed. */}
        <Route
          path={routes.attempt.path}
          element={lazyPage(
            <RequireRole>
              <QuizPlayerPage Page={Page} />
            </RequireRole>,
            t('attempt.title'),
          )}
        />
        <Route
          path={routes.results.path}
          element={lazyPage(<MyResultsPage Page={Page} basePath={props.basePath} />, t('results.title'))}
        />
        <Route path={routes.result.path} element={lazyPage(<QuizResultPage Page={Page} />, t('result.title'))} />
        <Route
          path={routes.detail.path}
          element={lazyPage(<QuizDetail Page={Page} basePath={props.basePath} />, t('detail.title'))}
        />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}
