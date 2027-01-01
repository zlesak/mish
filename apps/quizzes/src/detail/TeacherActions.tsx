import { useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { failureOutcome, isApiError, useAction } from '@mish/api-client';
import {
  deleteQuiz,
  getGetQuizQueryKey,
  getListQuizzesQueryKey,
  publishQuiz,
  unpublishQuiz,
  type QuickQuiz,
} from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { DeleteDialog } from '@mish/remote-kit/delete-dialog';
import { Button, linkButtonClass } from '@mish/ui/button';
import { useIsOpen } from '@mish/ui/leave-guard';
import { showToast } from '@mish/ui/toast';
import { LazyDialog } from '@mish/ui/notification';
import { hrefs, JOIN_STATE } from '../routes';
import { useViewer } from '../common/viewer';
import { useProblemText } from '../common/problem';
import { ChangeOwner } from './ChangeOwner';
import styles from './Detail.module.css';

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
  /** `unknown`: the title when the action got no answer and may be done all the same (#638). */
  onError: (error: unknown, unknown?: string) => void;
}) {
  const { t } = useTranslation('quizzes');
  const viewer = useViewer();
  const navigate = useNavigate();
  const isOpen = useIsOpen();
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<Dialog>(null);
  const action = useAction<'publish' | 'unpublish' | 'delete'>();
  const busy = action.pending;
  const id = quiz.id ?? '';
  const whoId = useId();
  const version = quiz.version ?? 1;
  const name = quiz.name?.trim() || t('common.unnamed');
  const manage = viewer.canManage(quiz);

  /** What a failure says once the page is gone: refused, unanswered. */
  const left = {
    publish: { refused: t('detail.teacher.left.notPublished'), unanswered: t('detail.teacher.left.publishUnknown') },
    unpublish: {
      refused: t('detail.teacher.left.notUnpublished'),
      unanswered: t('detail.teacher.left.unpublishUnknown'),
    },
    delete: { refused: t('detail.teacher.left.notDeleted'), unanswered: t('detail.teacher.left.deleteUnknown') },
  };

  /** Runs one write; the listings are stale after any of them. */
  async function send(kind: NonNullable<typeof busy>, write: () => Promise<object | void>, done: () => void) {
    onError(null);
    try {
      // The answer is a part of the quiz: the page shows its state at once, not the old one until it is read again.
      const next = await write();
      if (next) queryClient.setQueryData(getGetQuizQueryKey(id), (old?: object) => old && { ...old, ...next });
      queryClient.removeQueries({ queryKey: getListQuizzesQueryKey(), type: 'inactive' });
      void queryClient.invalidateQueries({ queryKey: getListQuizzesQueryKey() });
      done();
    } catch (failure) {
      if (isOpen()) onError(failure, failureOutcome(failure) === 'unanswered' ? left[kind].unanswered : undefined);
      else {
        const outcome = failureOutcome(failure);
        // A deletion answered 404: it is gone, "not deleted" would mislead.
        const gone = kind === 'delete' && isApiError(failure) && failure.status === 404;
        const title = gone ? problemText(failure) : outcome && left[kind][outcome];
        if (title) showToast({ tone: 'warning', title, description: name });
      }
    } finally {
      setDialog(null);
    }
  }
  const run = (kind: NonNullable<typeof busy>, write: () => Promise<object | void>, done: () => void) =>
    action.run(() => send(kind, write, done), kind);

  const publish = () =>
    run(
      'publish',
      () => publishQuiz(id, { version }),
      () => {
        const who = quiz.chapterId ? t('detail.teacher.seenBy.chapter') : t('detail.teacher.seenBy.everybody');
        showToast({ tone: 'success', title: t('detail.teacher.published', { name }), description: who });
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
      {/* NAV-028: the main action first, deleting last, also behind the change of the owner. */}
      {manage ? (
        <>
          {/* Publishing and its opposite share a key: the button, and the focus on it, survive the change (#670). */}
          {quiz.state === 'published' ? null : (
            <Button
              key="publication"
              isPending={busy === 'publish'}
              pendingLabel={t('detail.teacher.publishing')}
              onPress={() => void publish()}
              aria-describedby={whoId}
            >
              {t('detail.teacher.publish')}
            </Button>
          )}
          {viewer.isTeacher ? (
            <Link key="results" className={linkButtonClass('secondary')} to={hrefs.overview(basePath, id)}>
              {t('detail.teacher.results')}
            </Link>
          ) : null}
          <Link key="edit" className={linkButtonClass('secondary')} to={hrefs.edit(basePath, id)}>
            {t('detail.teacher.edit')}
          </Link>
          {quiz.state === 'published' ? (
            <Button
              key="publication"
              variant="quiet"
              isPending={busy === 'unpublish'}
              pendingLabel={t('detail.teacher.unpublishing')}
              onPress={() => setDialog('unpublish')}
            >
              {t('detail.teacher.unpublish')}
            </Button>
          ) : null}
        </>
      ) : null}
      {viewer.isAdmin ? <ChangeOwner quiz={quiz} isAdmin={viewer.isAdmin} onChanged={onChanged} /> : null}
      {manage ? (
        <Button
          variant="quiet"
          isPending={busy === 'delete'}
          pendingLabel={t('detail.teacher.deleting')}
          onPress={() => setDialog('delete')}
        >
          {t('detail.teacher.delete')}
        </Button>
      ) : null}
      {/* Results stay with the quiz's owner (ASM-055): said where a colleague would look for them. Her name is the
          author's while she still owns the quiz; the quiz carries no owner's name. */}
      {viewer.isTeacher && !manage ? (
        <p className={styles.whoSees}>
          {quiz.creatorName && quiz.creatorId === quiz.ownerId
            ? t('detail.teacher.resultsOwner.named', { name: quiz.creatorName })
            : t('detail.teacher.resultsOwner.unnamed')}
        </p>
      ) : null}
      {manage && quiz.state !== 'published' ? (
        <p id={whoId} className={styles.whoSees}>
          {quiz.chapterId ? (
            t('detail.teacher.whoSees.chapter')
          ) : (
            <>
              {t('detail.teacher.whoSees.everybody')}{' '}
              <Link to={hrefs.edit(basePath, id)} state={JOIN_STATE}>
                {t('detail.teacher.whoSees.join')}
              </Link>
            </>
          )}
        </p>
      ) : null}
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
      <DeleteDialog
        isOpen={dialog === 'delete'}
        onClose={() => setDialog(null)}
        title={t('detail.teacher.deleteDialog.title', { name })}
        confirmLabel={t('detail.teacher.deleteDialog.confirm')}
        isPending={busy === 'delete'}
        onConfirm={() => void remove()}
        goes={[t('detail.teacher.deleteDialog.goes.quiz')]}
        stays={[
          t('detail.teacher.deleteDialog.stays.results'),
          t('detail.teacher.deleteDialog.stays.attempts'),
          t('detail.teacher.deleteDialog.stays.content'),
        ]}
      />
    </>
  );
}
