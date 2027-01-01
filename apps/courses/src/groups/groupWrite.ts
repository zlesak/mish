// One create of a group from the list and one save of it on its page, after their checks: the storing
// (@mish/remote-kit/store-item), and what each makes of its end. No hooks here.
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { isApiError, isServerFault, sameContent, type LostSave, type OpenCreate } from '@mish/api-client';
import { createGroup, getGroup, updateGroup, type Group, type GroupInput } from '@mish/api-client/courses';
import type { TFunction } from '@mish/i18n';
import { storeItem } from '@mish/remote-kit/store-item';
import type { useLeaveGuard } from '@mish/ui/leave-guard';
import { showToast } from '@mish/ui/toast';
import { reloadGroupLists } from '../common/copies';
import { unanswered } from '../common/unanswered';
import { hrefs } from '../routes';

/** The requests of a group, as the shared storing takes them. */
const requests = {
  create: (body: GroupInput, key: string) => createGroup(body, { headers: { 'Idempotency-Key': key } }),
  read: (id: string) => getGroup(id),
  update: (id: string, { version, ...body }: GroupInput & { version: number }) =>
    updateGroup(id, { ...body, description: body.description ?? null, version }),
};

/** What one create from the list works with. */
export interface GroupCreate {
  basePath: string;
  createRef: RefObject<OpenCreate<GroupInput> | undefined>;
  lostRef: RefObject<LostSave<Group> | undefined>;
  guard: ReturnType<typeof useLeaveGuard>;
  isOpen: () => boolean;
  queryClient: QueryClient;
  t: TFunction<'groups'>;
  problemText: (error: unknown) => string;
  setFailure: Dispatch<SetStateAction<string>>;
  /** Closes and empties the form, and forgets what is open. */
  cancel: () => void;
}

/** The group is there; `changed`: someone else has changed it since, and the typed text is not in it. */
async function createDone(ctx: GroupCreate, id: string, name: string, changed: boolean) {
  const { createRef, lostRef, guard, isOpen, queryClient, t } = ctx;
  createRef.current = undefined;
  lostRef.current = undefined;
  ctx.setFailure('');
  // #584: after leaving, the author stays where they are and the message names the group.
  const named = isOpen() ? null : { description: name };
  // A warning stays on screen until it is closed: what was typed does not go without a word.
  showToast(
    changed
      ? {
          tone: 'warning',
          title: t('groups:list.createChanged.title'),
          description: t('groups:list.createChanged.text', { name }),
        }
      : { tone: 'success', title: t('groups:list.create.done'), ...named },
  );
  await reloadGroupLists(queryClient);
  // #763: this page stays until the code of the next one has arrived; Back then finds no form that would create it again.
  ctx.cancel();
  guard.release(hrefs.group(ctx.basePath, id));
}

/** What the dialog says about a create, or the edit after a repeated one, that failed. */
function createFailure({ t, problemText }: GroupCreate, error: unknown, founded: boolean) {
  const code = isApiError(error) ? error.code : '';
  if (code === 'CREATE_UNKNOWN') return t('groups:list.createUnknown.text');
  if (code === 'CREATE_STALE') return t('groups:list.createStale.text');
  if (code === 'NOT_SAVED') return t('groups:list.editNotSaved.text');
  if (code === 'SAVE_UNKNOWN')
    return isServerFault(error) ? t('common:saveServerFault') : t('groups:detail.edit.saveUnknown.text');
  if (!unanswered(error)) return problemText(error);
  return founded ? t('groups:detail.edit.saveUnknown.text') : t('groups:list.createLost.text');
}

/** The title of the warning about a failure after the list was left. */
function leftTitle({ t }: GroupCreate, error: unknown, founded: boolean) {
  const code = isApiError(error) ? error.code : '';
  if (!founded) return unanswered(error) ? t('groups:left.createUnknown') : t('groups:left.notCreated');
  return code === 'SAVE_UNKNOWN' || (code !== 'NOT_SAVED' && unanswered(error))
    ? t('groups:left.saveUnknown')
    : t('groups:left.notSaved');
}

/** `founded`: the repeated create answered and the group was read; only its edit failed. */
function createFailed(ctx: GroupCreate, error: unknown, founded: boolean, name: string) {
  // Deleted meanwhile: what is known of its versions is not of the next group.
  if (isApiError(error) && error.code === 'CREATE_STALE') ctx.lostRef.current = undefined;
  // The group exists, under the text of the create: the list is to show it.
  if (founded) void reloadGroupLists(ctx.queryClient);
  if (!ctx.isOpen()) showToast({ tone: 'warning', title: leftTitle(ctx, error, founded), description: name });
  ctx.setFailure(createFailure(ctx, error, founded));
}

export async function writeNewGroup(ctx: GroupCreate, input: GroupInput) {
  const { createRef, lostRef } = ctx;
  /** The create that was sent, also a repeated one. */
  let open: OpenCreate<GroupInput> | undefined;
  const outcome = await storeItem<GroupInput, Group>({
    ...requests,
    body: input,
    target: undefined,
    memory: { create: createRef, lost: lostRef, unknownPublish: { current: undefined } },
    create: (body, key) => {
      open = createRef.current;
      return requests.create(body, key);
    },
    holds: (held) => sameContent({ name: held.name, description: held.description || undefined }, input),
    // The group as read says whether the text is in it.
    asRead: true,
    // Open until the new text is stored: without its answer the next submit comes here again.
    onOlderCreate: () => {
      createRef.current = open;
    },
  });
  if (outcome.stored) return createDone(ctx, (outcome.read ?? outcome.stored).id ?? '', input.name, false);
  const { failure, error, found } = outcome;
  // The group was changed after it was made: this form cannot show that version, the group's page can.
  if (found && failure.known === 'conflict') return createDone(ctx, found.id ?? '', input.name, true);
  createFailed(ctx, error, found !== undefined, input.name);
}

/** What one save on the group's page works with. */
export interface GroupSave {
  group: Group;
  /** The version the typed text goes over. */
  version: number;
  input: { name: string; description: string | null };
  lostRef: RefObject<LostSave<Group> | undefined>;
}

/** Stores the typed text of the group's page. Throws what the save failed with. */
export async function writeGroup({ group, version, input, lostRef }: GroupSave): Promise<Group> {
  const outcome = await storeItem<GroupInput, Group>({
    ...requests,
    body: input,
    target: { ...group, version },
    memory: { create: { current: undefined }, lost: lostRef, unknownPublish: { current: undefined } },
    holds: (found) => found.name === input.name && (found.description ?? null) === input.description,
    // Nothing is created here.
    onOlderCreate: () => undefined,
  });
  if (!outcome.stored) throw outcome.error;
  return outcome.stored;
}
