import { useEffect, useRef, useState } from 'react';
import { isApiError } from '@mish/api-client';
import { changeChapterOwner, getChapter, listChapterCollaborators, type Chapter } from '@mish/api-client/chapters';
import { useListCourses } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import { isNotTeacher, useOwnerChange } from '@mish/remote-kit/owner-change';
import { OwnerDialog } from '@mish/remote-kit/owner-dialog';
import { Checkbox } from '@mish/ui/checkbox';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';

/** The 422 of `keepPreviousOwnerAs` (O5): the previous owner is no known teacher, or the list is full. */
const keepRefusal = (error: unknown): string | null => {
  if (!isApiError(error) || error.status !== 422) return null;
  return error.errors?.find((e) => e.pointer === '/keepPreviousOwnerAs')?.code ?? null;
};

/**
 * "Změnit vlastníka" (#113, admin only: the button does not exist for anyone else, and the API refuses them anyway):
 * pick a teacher who has signed in at least once (`listUsers`, R32), confirm, done. Only `ownerId` changes (D6); the
 * previous owner keeps reading the chapter (R35) but can no longer edit it – unless the admin ticks "Ponechat předchozímu
 * vlastníkovi právo upravovat" (ADR 0010 O5, off by default): then the previous owner becomes a co-author (`edit`).
 */
export function ChangeOwner({
  chapter,
  isAdmin,
  onChanged,
}: {
  chapter: Chapter;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const [keep, setKeep] = useState(false);
  /** The page behind the dialog is older than that. It reads the chapter, and starts again, once the dialog closes. */
  const staleRef = useRef(false);
  const reread = () => {
    staleRef.current = false;
    onChanged();
  };
  const flow = useOwnerChange<Chapter, string | null>({
    object: chapter,
    isAdmin,
    read: (id) => getChapter(id),
    // `extra` of a try: the previous owner it was to keep as a co-author.
    send: (id, { ownerId, version, extra }) =>
      changeChapterOwner(id, {
        ownerId,
        version,
        ...(extra !== null ? { keepPreviousOwnerAs: 'edit' as const } : {}),
      }),
    // With "keep" the try is stored only if the previous owner is a co-author too.
    storedTry: async (id, tries) => {
      if (tries.some((o) => o.extra !== null)) {
        const { elements } = await listChapterCollaborators(id);
        const kept = tries.find((o) => elements.some((c) => c.userId === o.extra && c.right === 'edit'));
        if (kept) return kept;
      }
      return tries.find((o) => o.extra === null) ?? false;
    },
    onDone: (asked, stored) => {
      const title = t('owner.done', { name, owner: asked.name });
      // The change was an earlier try's, with "keep" other than asked for now.
      if (!stored || stored.extra === asked.extra) showToast({ tone: 'success', title });
      else
        showToast({
          tone: 'warning',
          title,
          description: stored.extra === null ? t('owner.keep.keptNot') : t('owner.keep.kept'),
        });
      reread();
    },
    onStale: () => {
      staleRef.current = true;
      setKeep(false);
    },
    onReset: () => setKeep(false),
    texts: {
      offline: t('owner.offline'),
      unknown: `${t('owner.unknown')}. ${t('owner.checkState')}`,
      conflict: t('owner.conflict'),
      earlier: (owner) => t('owner.earlier', { owner }),
    },
  });
  const { step, now, picked } = flow;
  useEffect(() => {
    if (step === null && staleRef.current) reread();
  });
  // Course grants of a teacher reach only chapters she has a right to (CRS-035): a handover may end a student's access.
  const inCourses = useListCourses(
    { chapterId: chapter.id ?? '', size: 1 },
    { query: { enabled: isAdmin && step === 'confirm' && !!chapter.id } },
  );
  if (!isAdmin) return null;

  const name = chapter.name ?? t('common.unnamed');
  // The option only means something for a previous owner other than the new one (the box is shown only then).
  const keepEffective = keep && !!now.ownerId && now.ownerId !== picked?.id;

  return (
    <OwnerDialog
      flow={flow}
      variant="quiet"
      problemText={problemText}
      errorText={(error) =>
        isNotTeacher(error)
          ? t('owner.notTeacher')
          : keepRefusal(error) === 'COLLABORATOR_LIMIT_REACHED'
            ? t('owner.keep.limit')
            : keepRefusal(error)
              ? t('owner.keep.notTeacher')
              : problemText(error)
      }
      onPick={(id) => {
        // A new pick (also after "Zpět") starts with the option off (O5: off by default).
        setKeep(false);
        flow.choose(id);
      }}
      onConfirm={() => void flow.confirm(keepEffective ? (now.ownerId ?? null) : null)}
      texts={{
        button: t('owner.button'),
        title: t('owner.title', { name }),
        close: t('owner.close'),
        search: t('owner.search'),
        cancel: t('owner.cancel'),
        pick: t('owner.pick'),
        list: t('owner.list'),
        count: (count) => t('owner.count', { count }),
        loading: t('owner.loading'),
        error: t('owner.error'),
        empty: { title: t('owner.empty.title'), description: t('owner.empty.text') },
        hint: t('owner.hint'),
        confirmTitle: t('owner.confirm.title'),
        back: t('owner.confirm.back'),
        changing: t('owner.changing'),
        confirm: t('owner.confirm.button'),
      }}
    >
      <p>
        {keepEffective
          ? t('owner.confirm.textKeep', { name, owner: picked?.name ?? '' })
          : t('owner.confirm.text', { name, owner: picked?.name ?? '' })}
      </p>
      {now.ownerId && now.ownerId !== picked?.id && !keepEffective && inCourses.data?.total ? (
        <p>{t('owner.confirm.courses')}</p>
      ) : null}
      {now.ownerId && now.ownerId !== picked?.id ? (
        <Checkbox
          label={t('owner.keep.label')}
          description={t('owner.keep.description')}
          checked={keep}
          onChange={setKeep}
        />
      ) : null}
    </OwnerDialog>
  );
}
