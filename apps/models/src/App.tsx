import { lazy, type ReactNode } from 'react';
import { Route, Routes, useParams } from 'react-router';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { routes } from './routes';
import { useViewer } from './common/viewer';

// The listing, the detail (3D scene) and the upload form are chunks of their own: the listing never loads the other
// pages' code and @mish/ui entries (dialogs, upload components), and they never load the listing's (filter bar,
// pagination, rows) – nfr.md budgets, M2-3.
const ModelList = lazy(() => import('./listing/ModelList').then((m) => ({ default: m.ModelList })));
const ModelDetailPage = lazy(() => import('./detail/ModelDetailPage').then((m) => ({ default: m.ModelDetailPage })));
const ModelFormPage = lazy(() => import('./form/ModelForm').then((m) => ({ default: m.ModelFormPage })));

/**
 * The edit route admits a teacher or an admin (an admin has no teacher role, D2), and the page decides per model
 * whether the user may edit it. Anyone else meets the shell's teacher guard before the form's code downloads.
 * Uploading stays teacher-only. One guard for both routes, so that the form is not started again when a new model takes
 * its edit address.
 */
function EditorGuard({ RequireRole, children }: RemoteAppProps & { children: ReactNode }) {
  const viewer = useViewer();
  const { modelId } = useParams();
  // An admin without the teacher role passes by the role they have: the guard's notice after an expired session stays.
  const adminOnly = modelId && viewer.status === 'signed-in' && viewer.isAdmin && !viewer.isTeacher;
  return <RequireRole role={adminOnly ? 'admin' : routes.edit.role}>{children}</RequireRole>;
}

/**
 * MF-03: the one expose of the remote; routes are relative to the base path the shell mounted it under, and any other
 * path is the shell's 404 page.
 */
export default function ModelsApp(props: RemoteAppProps) {
  const { NotFound } = props;
  // The role guard sits outside the lazy page: a student is turned away before the form's code is downloaded.
  // One element for both routes, so that the form is not started again when a new model takes its edit address.
  const form = (
    <EditorGuard {...props}>
      <ModelFormPage {...props} />
    </EditorGuard>
  );
  return (
    <div data-remote="models" data-base-path={props.basePath}>
      <Routes>
        <Route index element={<ModelList {...props} />} />
        <Route path={routes.create.path} element={form} />
        <Route path={routes.edit.path} element={form} />
        <Route path={routes.detail.path} element={<ModelDetailPage {...props} />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </div>
  );
}
