import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Route, Routes, useParams } from 'react-router';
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
const EditorPage = lazy(() => import('./editor/ChapterEditorPage').then((m) => ({ default: m.ChapterEditorPage })));

/** While a page's chunk loads: the shell's template with a neutral title, so there is always one h1. */
function Loading({ Page, Waiting = Skeleton }: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  return (
    <Page title={t('page.title')}>
      <Waiting label={t('common.loading')} />
    </Page>
  );
}

/**
 * The edit route admits a teacher or an admin (permissions.yaml chapter.edit-own for the owner teacher,
 * chapter.edit-others for an admin, D1; an admin has no teacher role, D2; chapter.edit-collaborator for a co-author,
 * ADR 0010 R106), and the page decides per chapter (`canEdit`). Anyone else (anonymous, student) meets the shell's teacher guard: sign-in or the 403 page, before the
 * editor's code downloads. Creating stays teacher-only (admin is `deny` for chapter.create). The group pages are in
 * the remote courses since #457. One guard for both editor routes, and the same tree for a teacher on either, so that
 * the form is not started again when a new chapter takes its edit address.
 */
function ManageGuard({ RequireRole, children }: RemoteAppProps & { children: ReactNode }) {
  const viewer = useViewer();
  const { chapterId } = useParams();
  // An admin without the teacher role passes by the role they have: the guard's notice after an expired session stays.
  const adminOnly = chapterId && viewer.status === 'signed-in' && viewer.isAdmin && !viewer.isTeacher;
  return <RequireRole role={adminOnly ? 'admin' : routes.edit.role}>{children}</RequireRole>;
}

/**
 * MF-03: the one expose of the remote; routes are relative to the base path the shell mounted it under, and any other
 * path is the shell's 404 page.
 */
export default function ChaptersApp(props: RemoteAppProps) {
  const { NotFound, events } = props;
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
  const editor = <ManageGuard {...props}>{lazyPage(<EditorPage {...props} />)}</ManageGuard>;
  return (
    <div data-remote="chapters" data-base-path={props.basePath}>
      <Routes>
        <Route index element={lazyPage(<ChapterList {...props} />)} />
        {/* The role guard sits outside the lazy page: a student is turned away before the editor's code downloads. */}
        <Route path={routes.create.path} element={editor} />
        <Route path={routes.edit.path} element={editor} />
        <Route path={routes.detail.path} element={lazyPage(<ChapterReaderPage {...props} />)} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}
