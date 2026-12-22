import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  deleteQuiz,
  getListQuizzesQueryKey,
  publishQuiz,
  unpublishQuiz,
  type QuickQuiz,
} from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { useIsOpen } from '@mish/ui/leave-guard';
import { showToast } from '@mish/ui/toast';
import { LazyDialog } from '@mish/ui/notification';
import { hrefs } from '../routes';
import { useViewer } from '../common/viewer';
import { ChangeOwner } from './ChangeOwner';
import links from '../common/links.module.css';

type Dialog = null | 'unpublish' | 'delete';

/**
 * The actions of whoever manages the quiz (owner teacher, admin; D1) in the page header: Upravit, Publikovat / Zrušit
 * publikování, Smazat and, for an admin, Změnit vlastníka (#113). The buttons exist only for them; the API checks every
 * request. Publish, unpublish and delete carry the version the user saw (F18, R36): a quiz changed meanwhile answers 409
 * and the page reloads it (`onError`).
 */
export function TeacherActions({
  quiz,
  basePath,
  onChanged,
  onError,
}: {
  quiz: QuickQuiz;
  basePath: string;
  onChanged: () => void;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation('quizzes');
  const viewer = useViewer();
  const navigate = useNavigate();
  const isOpen = useIsOpen();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState<null | 'publish' | 'unpublish' | 'delete'>(null);
  const id = quiz.id ?? '';
  const version = quiz.version ?? 1;
  const name = quiz.name?.trim() || t('common.unnamed');
  const manage = viewer.canManage(quiz);

  /** Runs one write; the listings are stale after any of them. */
  async function run(kind: NonNullable<typeof busy>, write: () => Promise<unknown>, done: () => void) {
    setBusy(kind);
    onError(null);
    try {
      await write();
      void queryClient.invalidateQueries({ queryKey: getListQuizzesQueryKey() });
      done();
    } catch (failure) {
      onError(failure);
    } finally {
      setBusy(null);
      setDialog(null);
    }
  }

  const publish = () =>
    run(
      'publish',
      () => publishQuiz(id, { version }),
      () => {
        showToast({ tone: 'success', title: t('detail.teacher.published', { name }) });
        onChanged();
      },
    );
  const unpublish = () =>
    run(
      'unpublish',
      () => unpublishQuiz(id, { version }),
      () => {
        showToast({ tone: 'success', title: t('detail.teacher.unpublished', { name }) });
        onChanged();
      },
    );
  const remove = () =>
    run(
      'delete',
      () => deleteQuiz(id, { version }),
      () => {
        showToast({ tone: 'success', title: t('detail.teacher.deleted', { name }) });
        // #584: the author who left meanwhile stays where they are; the message above names the quiz.
        if (isOpen()) void navigate(hrefs.list(basePath));
      },
    );

  return (
    <>
      {manage ? (
        <>
          {viewer.isTeacher ? (
            <Link className={links.quietLink} to={hrefs.overview(basePath, id)}>
              {t('detail.teacher.results')}
            </Link>
          ) : null}
          <Link className={links.quietLink} to={hrefs.edit(basePath, id)}>
            {t('detail.teacher.edit')}
          </Link>
          {quiz.state === 'published' ? (
            <Button
              variant="secondary"
              isPending={busy === 'unpublish'}
              pendingLabel={t('detail.teacher.unpublishing')}
              onPress={() => setDialog('unpublish')}
            >
              {t('detail.teacher.unpublish')}
            </Button>
          ) : (
            <Button
              isPending={busy === 'publish'}
              pendingLabel={t('detail.teacher.publishing')}
              onPress={() => void publish()}
            >
              {t('detail.teacher.publish')}
            </Button>
          )}
          <Button
            variant="secondary"
            isPending={busy === 'delete'}
            pendingLabel={t('detail.teacher.deleting')}
            onPress={() => setDialog('delete')}
          >
            {t('detail.teacher.delete')}
          </Button>
        </>
      ) : null}
      {viewer.isAdmin ? <ChangeOwner quiz={quiz} isAdmin={viewer.isAdmin} onChanged={onChanged} /> : null}
      <LazyDialog
        isOpen={dialog === 'unpublish'}
        onOpenChange={(open) => !open && setDialog(null)}
        role="alertdialog"
        title={t('detail.teacher.unpublishDialog.title')}
        closeLabel={t('detail.teacher.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('detail.teacher.unpublishDialog.keep')}
            </Button>
            <Button onPress={() => void unpublish()}>{t('detail.teacher.unpublish')}</Button>
          </>
        )}
      >
        <p>{t('detail.teacher.unpublishDialog.text', { name })}</p>
      </LazyDialog>
      <LazyDialog
        isOpen={dialog === 'delete'}
        onOpenChange={(open) => !open && setDialog(null)}
        role="alertdialog"
        title={t('detail.teacher.deleteDialog.title')}
        closeLabel={t('detail.teacher.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('detail.teacher.cancel')}
            </Button>
            <Button variant="accent" onPress={() => void remove()}>
              {t('detail.teacher.delete')}
            </Button>
          </>
        )}
      >
        <p>{t('detail.teacher.deleteDialog.text', { name })}</p>
      </LazyDialog>
    </>
  );
}
