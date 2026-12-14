import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Route, Routes } from 'react-router';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Skeleton } from '@mish/ui/skeleton';
import { routes } from './routes';
import { useViewer } from './common/viewer';
import { getListModelsByIdsQueryKey } from '@mish/api-client/models';

// The listing and the reader are chunks of their own: the reader (content renderer, 3D scene) never loads the listing's
// @mish/ui entries (filter bar, pagination, badges) and the listing never loads the reader's (nfr.md budgets, M2-3,
// DEVCR-M2-8 budget note).
const ChapterList = lazy(() => import('./list/ChapterList').then((m) => ({ default: m.ChapterList })));
const ChapterReaderPage = lazy(() => import('./reader/ChapterReader').then((m) => ({ default: m.ChapterReaderPage })));
// The editor is its own chunk, and the rich-text editor library a further one inside it (editor/content): neither the
// listing nor the reader ever downloads them (M2-10, nfr.md `editor` row; a network e2e test asserts it).
const ChapterCreatePage = lazy(() =>
  import('./editor/ChapterEditorPage').then((m) => ({ default: m.ChapterCreatePage })),
);
const ChapterEditPage = lazy(() => import('./editor/ChapterEditorPage').then((m) => ({ default: m.ChapterEditPage })));
// Groups and joining with a code (V11-8) are chunks of their own: neither the listing nor the reader downloads them.
const GroupListPage = lazy(() => import('./groups/GroupList').then((m) => ({ default: m.GroupListPage })));
const GroupDetailPage = lazy(() => import('./groups/GroupDetail').then((m) => ({ default: m.GroupDetailPage })));
const JoinPage = lazy(() => import('./groups/JoinByCode').then((m) => ({ default: m.JoinPage })));
// Courses (PV-4): one chunk for the four pages (courses/index.ts).
const CourseListPage = lazy(() => import('./courses').then((m) => ({ default: m.CourseListPage })));
const CoursePage = lazy(() => import('./courses').then((m) => ({ default: m.CoursePage })));
const CourseCreatePage = lazy(() => import('./courses').then((m) => ({ default: m.CourseCreatePage })));
const CourseEditPage = lazy(() => import('./courses').then((m) => ({ default: m.CourseEditPage })));

/** While a page's chunk loads: the shell's template with a neutral title, so there is always one h1. */
function Loading({ Page }: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  return (
    <Page title={t('page.title')}>
      <Skeleton label={t('common.loading')} rows={3} />
    </Page>
  );
}

/**
 * The edit route admits a teacher or an admin (permissions.yaml chapter.edit-own for the owner teacher,
 * chapter.edit-others for an admin, D1; an admin has no teacher role, D2), and the page decides per chapter
 * (`canManage`). Anyone else (anonymous, student) meets the shell's teacher guard: sign-in or the 403 page, before the
 * editor's code downloads. Creating stays teacher-only (admin is `deny` for chapter.create). The group pages are
 * guarded the same way (group.read-own for the teacher, group.read-others for the admin, Q14 B).
 */
function ManageGuard({ RequireRole, children }: RemoteAppProps & { children: ReactNode }) {
  const viewer = useViewer();
  if (viewer.status === 'signed-in' && viewer.isAdmin) return children;
  return <RequireRole role={routes.edit.role}>{children}</RequireRole>;
}

/**
 * MF-03: the one expose of the remote; routes are relative to the base path the shell mounted it under, and any other
 * path is the shell's 404 page.
 */
export default function ChaptersApp(props: RemoteAppProps) {
  const { NotFound, RequireRole, events } = props;
  const queryClient = useQueryClient();
  // A chapter shows models (R25): when one changes elsewhere, the chapter pages read them again.
  useEffect(
    () =>
      events.on('content:changed', ({ kind }) => {
        if (kind === 'model') void queryClient.invalidateQueries({ queryKey: getListModelsByIdsQueryKey() });
      }),
    [events, queryClient],
  );
  const lazyPage = (page: ReactNode) => <Suspense fallback={<Loading {...props} />}>{page}</Suspense>;
  return (
    <div data-remote="chapters" data-base-path={props.basePath}>
      <Routes>
        <Route index element={lazyPage(<ChapterList {...props} />)} />
        {/* The role guard sits outside the lazy page: a student is turned away before the editor's code downloads. */}
        <Route
          path={routes.create.path}
          element={<RequireRole role={routes.create.role}>{lazyPage(<ChapterCreatePage {...props} />)}</RequireRole>}
        />
        <Route
          path={routes.edit.path}
          element={<ManageGuard {...props}>{lazyPage(<ChapterEditPage {...props} />)}</ManageGuard>}
        />
        <Route
          path={routes.groups.path}
          element={<ManageGuard {...props}>{lazyPage(<GroupListPage {...props} />)}</ManageGuard>}
        />
        <Route
          path={routes.group.path}
          element={<ManageGuard {...props}>{lazyPage(<GroupDetailPage {...props} />)}</ManageGuard>}
        />
        <Route path={routes.join.path} element={lazyPage(<JoinPage {...props} />)} />
        <Route path={routes.courses.path} element={lazyPage(<CourseListPage {...props} />)} />
        <Route
          path={routes.courseCreate.path}
          element={
            <RequireRole role={routes.courseCreate.role}>{lazyPage(<CourseCreatePage {...props} />)}</RequireRole>
          }
        />
        <Route path={routes.course.path} element={lazyPage(<CoursePage {...props} />)} />
        <Route
          path={routes.courseEdit.path}
          element={<ManageGuard {...props}>{lazyPage(<CourseEditPage {...props} />)}</ManageGuard>}
        />
        <Route path={routes.detail.path} element={lazyPage(<ChapterReaderPage {...props} />)} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}
