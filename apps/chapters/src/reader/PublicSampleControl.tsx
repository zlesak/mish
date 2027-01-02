// CH-078: on a published chapter, what teachers and the admin see of the public sample: that this chapter is it, and
// for the admin the buttons that mark and unmark it. The dialog says what becomes readable without an account.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetChapterPublicSampleQueryKey,
  useDeleteChapterPublicSample,
  useGetChapterPublicSample,
  useSetChapterPublicSample,
  type Chapter,
} from '@mish/api-client/chapters';
import { useListModelsByIds } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Checkbox } from '@mish/ui/checkbox';
import { LazyDialog, Notification } from '@mish/ui/notification';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';

interface PictureBlock {
  type: string;
  data?: { alt?: string; credit?: { author?: string; license?: string } };
}

const SampleNotice = () => {
  const { t } = useTranslation('chapters');
  return (
    <Notification tone="info" title={t('publicSample.is.title')} live="off">
      {t('publicSample.is.text')}
    </Notification>
  );
};

/** In the editor of the sample chapter and in its publish dialog: a stored change is public at once. */
export function PublicSampleNote({ chapterId }: { chapterId: string }) {
  const mark = useGetChapterPublicSample(chapterId, { query: { retry: false } });
  return mark.data?.sample === true ? <SampleNotice /> : null;
}

export default function PublicSampleControl({ chapter, isAdmin }: { chapter: Chapter; isAdmin: boolean }) {
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const id = chapter.id ?? '';
  const mark = useGetChapterPublicSample(id, { query: { retry: false } });
  const [open, setOpen] = useState<'set' | 'remove' | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const modelIds = [...(chapter.modelIds ?? [])];
  const models = useListModelsByIds({ ids: modelIds }, { query: { enabled: open === 'set' && modelIds.length > 0 } });
  const set = useSetChapterPublicSample();
  const remove = useDeleteChapterPublicSample();
  if (!mark.data) return null;

  const { sample, current } = mark.data;
  const name = chapter.name?.trim() || t('common.unnamed');
  const pictures = ((chapter.content as { blocks?: PictureBlock[] }).blocks ?? []).filter((b) => b.type === 'image');
  const uncredited = [
    ...(models.data ?? [])
      .filter((m) => !m.origin?.author || !m.origin.license)
      .map((m) => t('publicSample.uncredited.model', { name: m.name ?? '' })),
    ...pictures
      .filter((p) => !p.data?.credit?.author || !p.data.credit.license)
      .map((p) => t('publicSample.uncredited.picture', { name: p.data?.alt ?? '' })),
  ];
  const close = () => {
    setOpen(null);
    setConfirmed(false);
    set.reset();
    remove.reset();
  };
  const done = (title: string) => {
    showToast({ tone: 'success', title });
    close();
  };
  const reread = () => queryClient.invalidateQueries({ queryKey: getGetChapterPublicSampleQueryKey(id) });
  const confirm = () =>
    open === 'set'
      ? set.mutate(
          { chapterId: id, data: { version: chapter.version ?? 1, rightsConfirmed: true } },
          { onSuccess: () => done(t('publicSample.set.done')), onSettled: () => void reread() },
        )
      : remove.mutate(
          { chapterId: id },
          { onSuccess: () => done(t('publicSample.remove.done')), onSettled: () => void reread() },
        );
  const error = set.error ?? remove.error;
  const waiting = open === 'set' && modelIds.length > 0 && !models.data;

  return (
    <>
      {sample ? <SampleNotice /> : null}
      {isAdmin ? (
        <div>
          <Button variant="quiet" onPress={() => setOpen(sample ? 'remove' : 'set')}>
            {sample ? t('publicSample.remove.button') : t('publicSample.set.button')}
          </Button>
        </div>
      ) : null}
      {open ? (
        <LazyDialog
          isOpen
          onOpenChange={(next) => !next && close()}
          role="alertdialog"
          title={open === 'set' ? t('publicSample.set.title', { name }) : t('publicSample.remove.title', { name })}
          closeLabel={t('publicSample.close')}
          actions={() => (
            <>
              <Button variant="secondary" autoFocus onPress={close}>
                {t('publicSample.cancel')}
              </Button>
              <Button
                variant={open === 'set' ? 'primary' : 'danger'}
                isDisabled={open === 'set' && (!confirmed || waiting)}
                isPending={set.isPending || remove.isPending}
                pendingLabel={t('publicSample.pending')}
                onPress={confirm}
              >
                {open === 'set' ? t('publicSample.set.confirm') : t('publicSample.remove.button')}
              </Button>
            </>
          )}
        >
          {error ? <p role="alert">{problemText(error)}</p> : null}
          {open === 'remove' ? (
            <p>{t('publicSample.remove.text')}</p>
          ) : (
            <>
              <p>{t('publicSample.set.text')}</p>
              <ul>
                <li>{t('publicSample.set.chapter')}</li>
                <li>{t('publicSample.set.pictures', { count: pictures.length })}</li>
                <li>{t('publicSample.set.models', { names: (models.data ?? []).map((m) => m.name).join(', ') })}</li>
                <li>{t('publicSample.set.names')}</li>
              </ul>
              <p>{t('publicSample.set.later')}</p>
              {current && current.chapterId !== id ? (
                <p>{t('publicSample.set.replaces', { name: current.name })}</p>
              ) : null}
              {models.isError ? <p role="alert">{problemText(models.error)}</p> : null}
              {uncredited.length > 0 ? (
                <Notification tone="warning" title={t('publicSample.uncredited.title')} live="off">
                  <ul>
                    {[...new Set(uncredited)].map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </Notification>
              ) : null}
              <Checkbox label={t('publicSample.set.rights')} checked={confirmed} onChange={setConfirmed} />
            </>
          )}
        </LazyDialog>
      ) : null}
    </>
  );
}
