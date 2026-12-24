import { lazy, Suspense, type ReactNode } from 'react';
import { Route, Routes, useParams } from 'react-router';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Skeleton } from '@mish/ui/skeleton';
import { routes } from './routes';
import { useViewer } from './common/viewer';

// Every page is a chunk of its own, so a route downloads only its page: the listing never carries the editor (its
// chapter order, owners and the access form) and the course page never carries either (nfr.md budgets).
const CourseListPage = lazy(() => import('./CourseList').then((m) => ({ default: m.CourseListPage })));
const CoursePage = lazy(() => import('./CoursePage').then((m) => ({ default: m.CoursePage })));
const CourseEditorPage = lazy(() => import('./CourseEditor').then((m) => ({ default: m.CourseEditorPage })));
// Groups and joining with a code (V11-8; in this remote since #457) are chunks of their own as well.
const GroupListPage = lazy(() => import('./groups/GroupList').then((m) => ({ default: m.GroupListPage })));
const GroupDetailPage = lazy(() => import('./groups/GroupDetail').then((m) => ({ default: m.GroupDetailPage })));
const JoinPage = lazy(() => import('./groups/JoinByCode').then((m) => ({ default: m.JoinPage })));

/** While a page's chunk loads: the shell's template with a neutral title, so there is always one h1. */
function Loading({ Page, Waiting = Skeleton }: RemoteAppProps) {
  const { t } = useTranslation('courses');
  return (
    <Page title={t('list.title')}>
      <Waiting label={t('common.loading')} />
    </Page>
  );
}

/**
 * The edit route admits a teacher or an admin (permissions.yaml course.edit-own for an owner teacher, the admin
 * edits every course, D1; an admin has no teacher role, D2), and the page decides per course. Anyone else
 * (anonymous, student) meets the shell's teacher guard: sign-in or the 403 page, before the editor's code downloads.
 * Creating stays teacher-only. The group pages are guarded the same way (group.read-own for the teacher,
 * group.read-others for the admin, Q14 B); joining with a code is for every signed-in role (#234).
 */
function ManageGuard({ RequireRole, children }: RemoteAppProps & { children: ReactNode }) {
  const viewer = useViewer();
  // An admin passes by the role they have: the guard's notice after an expired session stays.
  const admin = viewer.status === 'signed-in' && viewer.isAdmin;
  return <RequireRole role={admin ? 'admin' : routes.edit.role}>{children}</RequireRole>;
}

/**
 * The guard of the course editor, one for both its routes. A teacher gets the same tree on `new` and `:courseId/edit`,
 * so a create does not remount the form; an admin who is no teacher only edits.
 */
function EditorGuard({ RequireRole, children }: RemoteAppProps & { children: ReactNode }) {
  const viewer = useViewer();
  const { courseId } = useParams();
  // An admin without the teacher role passes by the role they have: the guard's notice after an expired session stays.
  const adminOnly = courseId !== undefined && viewer.status === 'signed-in' && viewer.isAdmin && !viewer.isTeacher;
  return <RequireRole role={adminOnly ? 'admin' : routes.create.role}>{children}</RequireRole>;
}

/**
 * MF-03: the one expose of the remote; routes are relative to the base path the shell mounted it under, and any other
 * path is the shell's 404 page.
 */
export default function CoursesApp(props: RemoteAppProps) {
  const { NotFound } = props;
  const lazyPage = (page: ReactNode) => <Suspense fallback={<Loading {...props} />}>{page}</Suspense>;
  const editor = <EditorGuard {...props}>{lazyPage(<CourseEditorPage {...props} />)}</EditorGuard>;
  return (
    <div data-remote="courses" data-base-path={props.basePath}>
      <Routes>
        <Route index element={lazyPage(<CourseListPage {...props} />)} />
        {/* The role guard sits outside the lazy page: a student is turned away before the editor's code downloads. */}
        <Route path={routes.create.path} element={editor} />
        <Route path={routes.edit.path} element={editor} />
        <Route
          path={routes.groups.path}
          element={<ManageGuard {...props}>{lazyPage(<GroupListPage {...props} />)}</ManageGuard>}
        />
        <Route
          path={routes.group.path}
          element={<ManageGuard {...props}>{lazyPage(<GroupDetailPage {...props} />)}</ManageGuard>}
        />
        <Route path={routes.join.path} element={lazyPage(<JoinPage {...props} />)} />
        <Route path={routes.detail.path} element={lazyPage(<CoursePage {...props} />)} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}
