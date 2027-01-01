// What the model's page does with a save on its way and with its end: the model it goes on from, the address, the files
// the server holds by then, the messages and the other pages' copies. The steps that call it are modelWrite.ts.
import type { Dispatch, SetStateAction } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { publishedAt } from '@mish/api-client';
import { getGetModelQueryKey, getListModelsQueryKey, type Model } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import type { useLeaveGuard } from '@mish/ui/leave-guard';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { showToast } from '@mish/ui/toast';
import { hrefs } from '../routes';
import type { ApiFileNode, FileEntry } from './files';
import type { tellLeft } from './saveFailure';
import { readModel } from './saveRequests';
import type { SaveAction } from './saveState';
import type { PictureShot } from './useModelPicture';
import { useSaveToasts } from './useSaveToasts';
import type { useUploads } from './useUploads';

/** What the page does with a save on its way and with its end. */
export interface SavePage {
  isOpen: () => boolean;
  /** The other pages' copies of the model are old. */
  dropCopies: (modelId: string | undefined) => void;
  dispatch: Dispatch<SaveAction>;
  setModel: (model: Model) => void;
  /** The files to send over the model `held`. */
  filesOver: (held: Model['model']) => ApiFileNode;
  /** The same over the files the server holds for `held`. */
  storedFiles: (held: Model) => Promise<Model['model']>;
  /** The form goes on from the model an earlier create turned out to have made. */
  goOnFrom: (made: Model) => void;
  /** Something was typed since the press, and the form is still open. */
  typed: () => boolean;
  /** The form stays over `held`: what was typed meanwhile is unsaved. */
  stay: (held: Model, keepFocus?: boolean) => void;
  /** Everything is saved: the page goes to the model. */
  finish: (modelId: string, published: boolean) => void;
  changed: (modelId: string) => void;
  /** The entries take over what the server holds. */
  takeOver: (sent: readonly FileEntry[], tree: ApiFileNode) => void;
  sendFilesAgain: () => void;
  readPublishTarget: (modelId: string, own: number) => void;
  /** True when a refusal for a file that is not the model's any more was said. */
  fileGone: (error: unknown, held: Model, tree: ApiFileNode | null) => Promise<boolean>;
  toasts: ReturnType<typeof useSaveToasts>;
  /** Nothing was saved: said on the form, or once it was left (#584) in a message. */
  sayNotSaved: (error: unknown) => void;
  warnPicture: (shot: PictureShot) => void;
  leftTexts: Parameters<typeof tellLeft>[3];
  savedEarlier: (published: boolean) => void;
}

/** `takeOver` makes the entries what a finished save stored. */
export function useSavedFiles(uploads: ReturnType<typeof useUploads>) {
  const { t } = useTranslation('models');
  /** Says so when a file the author sees leaves with it. */
  function takeOver(sent: readonly FileEntry[], tree: ApiFileNode) {
    const { released, removed } = uploads.saved(sent, tree);
    const names = (files: readonly FileEntry[]) => files.map((e) => e.file.name).join(', ');
    const said = [
      ...(released.length > 0 ? [t('form.removedSaved.released', { files: names(released) })] : []),
      ...(removed.length > 0 ? [t('form.removedSaved.removed', { files: names(removed) })] : []),
    ];
    if (said.length > 0)
      showToast({ tone: 'warning', title: t('form.removedSaved.title'), description: said.join(' ') });
    return said.length > 0;
  }
  return takeOver;
}

export interface PageInput {
  /** The model as the form holds it at this render. */
  model: Model | undefined;
  setModel: Dispatch<SetStateAction<Model | undefined>>;
  dispatch: Dispatch<SaveAction>;
  guard: ReturnType<typeof useLeaveGuard>;
  basePath: string;
  events: RemoteAppProps['events'];
  onCreated: (id: string) => void;
  /** Whether the form holds something else than at this render. */
  changedSince: () => boolean;
  name: string;
}

type Saving = Omit<SavePage, 'filesOver' | 'storedFiles' | 'takeOver' | 'sendFilesAgain' | 'fileGone'>;

export function useSavePage(input: PageInput): Saving {
  const { model, setModel, dispatch, guard, basePath, events, onCreated, changedSince, name } = input;
  const { t } = useTranslation('models');
  const editing = model !== undefined;
  const queryClient = useQueryClient();
  const toasts = useSaveToasts(name, () => guard.isOpen());

  /** #559: a page not on screen must not show its old copy while it reads again. */
  const dropCopies = (id?: string) => {
    if (id) queryClient.removeQueries({ queryKey: getGetModelQueryKey(id), exact: true, type: 'inactive' });
    queryClient.removeQueries({ queryKey: getListModelsQueryKey(), type: 'inactive' });
  };
  const changed = (id: string) => events.emit('content:changed', { kind: 'model', id });
  /** A new model takes the address of its edit page. */
  const takeAddress = (id: string, keepFocus: boolean) => {
    onCreated(id);
    // Without typing and with nothing to read on this page, the shell takes the focus to it as usual.
    guard.replace(hrefs.edit(basePath, id), keepFocus ? SAME_PAGE_STATE : null);
  };

  /**
   * After a failed publish of a saved model the form stays: the server's copy has the textures and areas of the new
   * files. Not awaited, and taken only while the form is still at that version; without it the form keeps what it sent.
   * A publish of `own` that turns out to be stored after all is taken, and nothing is said about a failure.
   */
  async function readPublishTarget(modelId: string, own: number) {
    // eslint-disable-next-line mish/no-dropped-rejection -- without the copy the form keeps what it sent
    const current = await readModel(modelId).catch(() => undefined);
    if (!current) return;
    const published = publishedAt(current, own) && model?.state !== 'published';
    setModel((held) => (published || held?.version === current.version ? current : held));
    if (!published) return;
    dispatch({ type: 'publishStored' });
  }

  return {
    isOpen: () => guard.isOpen(),
    dispatch,
    setModel,
    toasts,
    dropCopies,
    changed,
    readPublishTarget: (id, own) => void readPublishTarget(id, own),
    goOnFrom(made) {
      setModel(made);
      takeAddress(made.id!, true);
      changed(made.id!);
    },
    typed: () => guard.isOpen() && changedSince(),
    stay(held, keepFocus = true) {
      dropCopies(held.id);
      setModel(held);
      dispatch({ type: 'saveStopped' });
      if (!editing) takeAddress(held.id!, keepFocus);
      changed(held.id!);
    },
    finish(modelId, published) {
      dropCopies(modelId);
      changed(modelId);
      toasts.successToast(published ? t('form.savedPublished') : editing ? t('form.saved') : t('form.created'));
      guard.release(hrefs.detail(basePath, modelId));
    },
    sayNotSaved(error) {
      if (guard.isOpen()) dispatch({ type: 'saveFailed', error });
      else toasts.toastLeft(t('form.left.notSaved'));
    },
    warnPicture(shot: PictureShot) {
      if (shot.failed)
        showToast({
          tone: 'warning',
          title: t('form.picture.notSaved.title'),
          description: shot.quota ? t('form.picture.quota') : t('form.picture.notSaved.text'),
        });
    },
    leftTexts: {
      filesFailed: t('form.left.filesFailed'),
      filesUnknown: t('form.left.filesUnknown'),
      notSaved: t('form.left.notSaved'),
      saveUnknown: t('form.left.saveUnknown'),
    },
    savedEarlier: (published) =>
      void showToast({ tone: 'warning', title: published ? t('form.publishedEarlier') : t('form.savedEarlier') }),
  };
}
