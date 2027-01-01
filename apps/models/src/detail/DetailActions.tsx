import { useId, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { failureOutcome, isApiError, useAction, savedBy } from '@mish/api-client';
import { deleteModel, publishModel, unpublishModel, type Model, type ModelUsage } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import { DeleteDialog } from '@mish/remote-kit/delete-dialog';
import { Button, linkButtonClass } from '@mish/ui/button';
import { useIsOpen } from '@mish/ui/leave-guard';
import { showToast } from '@mish/ui/toast';
import { LazyDialog } from '@mish/ui/notification';
import { useProblemText } from '../common/problem';
import { hrefs } from '../routes';
import styles from './ModelDetail.module.css';

type Open = null | 'delete' | 'unpublish' | 'conflict';

interface UsedBy {
  id: string;
  name?: string | null;
}

/** Chapters or quizzes a 409 MODEL_IN_USE names (`params.chapters`, `params.quizzes`, MOD-010/011, R43). */
function usedByOf(error: unknown, kind: 'chapters' | 'quizzes'): UsedBy[] {
  if (!isApiError(error) || error.code !== 'MODEL_IN_USE') return [];
  const list = error.params?.[kind];
  return Array.isArray(list)
    ? list.filter((c): c is UsedBy => typeof c === 'object' && c !== null && typeof c.id === 'string')
    : [];
}

/**
 * Actions of a model for whoever may manage it (owner teacher, admin; D1): edit, publish / unpublish and delete, each
 * destructive one behind a dialog with its impact from the usage projection (R27). The server decides anyway: a
 * delete of a used model is 409 MODEL_IN_USE with the chapters (shown in the dialog), a stale version 409
 * VERSION_CONFLICT (the conflict dialog reloads the model).
 */
export function DetailActions({
  model,
  basePath,
  usage,
  onChanged,
  extra,
}: {
  model: Model;
  basePath: string;
  usage: ModelUsage | undefined;
  onChanged: (model: Model | null) => void;
  /** More buttons after the model's own (the administrator's "Změnit vlastníka"). */
  extra?: ReactNode;
}) {
  const { t } = useTranslation('models');
  const navigate = useNavigate();
  const isOpen = useIsOpen();
  const problemText = useProblemText();
  const [open, setOpen] = useState<Open>(null);
  const [conflictBy, setConflictBy] = useState(() => savedBy(undefined));
  const whoId = useId();
  const request = useAction();
  const busy = request.pending !== null;
  /** The failed action; `unanswered`: what is said when the server may have done it all the same (#638). */
  const [failed, setFailed] = useState<{ error: unknown; unanswered: string } | null>(null);
  const error = failed?.error;
  const errorText =
    failed && failureOutcome(error) === 'unanswered'
      ? `${failed.unanswered}. ${t('detail.checkState')}`
      : problemText(error);
  const id = model.id ?? '';
  const name = model.name ?? t('common.unnamed');
  const version = model.version ?? 1;

  const fail = (failure: unknown, unanswered: string) => {
    if (isApiError(failure) && failure.code === 'VERSION_CONFLICT') {
      setFailed(null);
      setConflictBy(savedBy(failure));
      setOpen('conflict');
    } else setFailed({ error: failure, unanswered });
  };

  /** `left`: what a failure says once the page is gone; `removes`: a 404 then means it is gone already. */
  const send = async (
    action: () => Promise<void>,
    left: { refused: string; unanswered: string; removes?: boolean },
  ) => {
    setFailed(null);
    try {
      await action();
    } catch (failure) {
      if (isOpen()) fail(failure, left.unanswered);
      else {
        const outcome = failureOutcome(failure);
        const gone = left.removes && isApiError(failure) && failure.status === 404;
        const title = gone ? problemText(failure) : outcome && left[outcome];
        if (title) showToast({ tone: 'warning', title, description: name });
      }
    }
  };
  const run = (action: () => Promise<void>, left: Parameters<typeof send>[1]) => request.run(() => send(action, left));

  const publish = () =>
    run(
      async () => {
        const next = await publishModel(id, { version });
        showToast({ tone: 'success', title: t('detail.published') });
        onChanged(next);
      },
      { refused: t('detail.left.notPublished'), unanswered: t('detail.left.publishUnknown') },
    );
  const unpublish = () =>
    run(
      async () => {
        const next = await unpublishModel(id, { version });
        setOpen(null);
        showToast({ tone: 'success', title: t('detail.unpublished') });
        onChanged(next);
      },
      { refused: t('detail.left.notUnpublished'), unanswered: t('detail.left.unpublishUnknown') },
    );
  const remove = () =>
    run(
      async () => {
        await deleteModel(id, { version });
        setOpen(null);
        showToast({ tone: 'success', title: t('detail.deleted', { name }) });
        onChanged(null);
        // #584: the author who left meanwhile stays where they are; the message above names the model.
        if (isOpen()) void navigate(hrefs.list(basePath));
      },
      { refused: t('detail.left.notDeleted'), unanswered: t('detail.left.deleteUnknown'), removes: true },
    );

  const chapters = usage?.chapters ?? [];
  const quizzes = usage?.quizzes ?? [];
  const refused = usedByOf(error, 'chapters');
  const refusedQuizzes = usedByOf(error, 'quizzes');
  const inUse = refused.length + refusedQuizzes.length > 0;
  const chapterName = (item: UsedBy) => item.name ?? t('detail.usage.unnamedChapter', { id: item.id });
  const quizName = (item: UsedBy) => item.name ?? t('detail.usage.unnamedQuiz', { id: item.id });
  const usageList = (items: readonly UsedBy[], nameOf: (item: UsedBy) => string) => (
    <ul className={styles.usage}>
      {items.map((item) => (
        <li key={item.id}>{nameOf(item)}</li>
      ))}
    </ul>
  );

  const edit = (
    <Link key="edit" className={linkButtonClass('secondary')} to={hrefs.edit(basePath, id)}>
      {t('detail.edit')}
    </Link>
  );

  return (
    <div className={styles.actions}>
      {/* NAV-028: the main action first. The shared key keeps the button, and the focus on it, over the change. */}
      {model.state === 'published'
        ? [
            edit,
            <Button key="publication" variant="quiet" onPress={() => (setFailed(null), setOpen('unpublish'))}>
              {t('detail.unpublish')}
            </Button>,
          ]
        : [
            <Button
              key="publication"
              variant="secondary"
              isPending={busy && open === null}
              pendingLabel={t('detail.publishing')}
              onPress={() => void publish()}
              aria-describedby={whoId}
            >
              {t('detail.publish')}
            </Button>,
            edit,
          ]}
      {extra}
      <Button variant="quiet" onPress={() => (setFailed(null), setOpen('delete'))}>
        {t('detail.delete')}
      </Button>
      {model.state === 'published' ? null : (
        <p id={whoId} className={styles.whoSees}>
          {t('whoSees')}
        </p>
      )}
      {open === null && error ? (
        <p role="alert" className={styles.actionError}>
          {errorText}
        </p>
      ) : null}

      <DeleteDialog
        isOpen={open === 'delete'}
        onClose={() => setOpen(null)}
        title={t('detail.deleteDialog.title', { name })}
        confirmLabel={t('detail.deleteDialog.confirm')}
        isPending={busy}
        onConfirm={() => void remove()}
        goes={[t('detail.deleteDialog.goes.files'), t('detail.deleteDialog.goes.results')]}
        stays={[t('detail.deleteDialog.stays.content'), t('detail.deleteDialog.stays.results')]}
      >
        {/* A refusal names them itself: each is named once. */}
        {!inUse && chapters.length > 0 ? (
          <>
            <p>{t('detail.deleteDialog.used', { count: chapters.length })}</p>
            {usageList(chapters, chapterName)}
          </>
        ) : null}
        {!inUse && quizzes.length > 0 ? (
          <>
            <p>{t('detail.deleteDialog.usedQuizzes', { count: quizzes.length })}</p>
            {usageList(quizzes, quizName)}
          </>
        ) : null}
        {error ? (
          <div role="alert">
            <p>{errorText}</p>
            {refused.length > 0 ? usageList(refused, chapterName) : null}
            {refusedQuizzes.length > 0 ? usageList(refusedQuizzes, quizName) : null}
          </div>
        ) : null}
      </DeleteDialog>

      <LazyDialog
        isOpen={open === 'unpublish'}
        onOpenChange={(isOpen) => !isOpen && setOpen(null)}
        role="alertdialog"
        title={t('detail.unpublishDialog.title')}
        closeLabel={t('common.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('common.cancel')}
            </Button>
            <Button isPending={busy} pendingLabel={t('detail.unpublishing')} onPress={() => void unpublish()}>
              {t('detail.unpublishDialog.confirm')}
            </Button>
          </>
        )}
      >
        <p>{t('detail.unpublishDialog.text', { name })}</p>
        {chapters.length > 0 ? (
          <>
            <p>{t('detail.unpublishDialog.used', { count: chapters.length })}</p>
            {usageList(chapters, chapterName)}
          </>
        ) : null}
        {quizzes.length > 0 ? (
          <>
            <p>{t('detail.unpublishDialog.usedQuizzes', { count: quizzes.length })}</p>
            {usageList(quizzes, quizName)}
          </>
        ) : null}
        {chapters.length === 0 && quizzes.length === 0 ? <p>{t('detail.unpublishDialog.unused')}</p> : null}
        {error ? <p role="alert">{errorText}</p> : null}
      </LazyDialog>

      <LazyDialog
        isOpen={open === 'conflict'}
        onOpenChange={(isOpen) => !isOpen && setOpen(null)}
        role="alertdialog"
        title={t('conflict.title')}
        closeLabel={t('common.close')}
        actions={() => (
          <Button
            onPress={() => {
              setOpen(null);
              onChanged(model);
            }}
          >
            {t('conflict.reload')}
          </Button>
        )}
      >
        <p>{t('conflict.text', { name, who: conflictBy.who, author: conflictBy.name })}</p>
      </LazyDialog>
    </div>
  );
}
