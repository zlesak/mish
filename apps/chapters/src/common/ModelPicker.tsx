import { useEffect, useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { useListModels, useListModelsByIds } from '@mish/api-client/models';
import { useFormat, usePartialNote, useTranslation } from '@mish/i18n';
import { ModelThumb } from '@mish/remote-kit/model-thumb';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { linkButtonClass } from '@mish/ui/button';

// The dialog (React Aria overlay, ~40 kB gzip) loads when the teacher first opens it, never with the editor page.
const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

/** Where the models remote takes uploads (its route `new`, apps/models/src/routes.ts; the shell mounts it at /models). */
const MODEL_UPLOAD_HREF = '/models/new';
const SEARCH_DELAY_MS = 250;

export interface PickerTarget {
  /** null = the chapter's main model, otherwise the title of the subchapter. */
  subchapterTitle: string | null;
  selectedId?: string;
}

export interface ModelPickerProps {
  target: PickerTarget | null;
  onSelect: (model: { id: string; name: string }) => void;
  onClose: () => void;
  /** For a chapter not published: the signed-in teacher, whose own draft models are offered too (CH-075). */
  ownDraftsOf?: string | undefined;
}

/**
 * Choosing a model for the chapter or a subchapter (#50, board KStavy "Výběr modelu"): published models and, for a
 * chapter not published, the teacher's own drafts (only publishing needs them published, MODEL_NOT_PUBLISHED),
 * searched on the server by name, with the way to upload one when there is none.
 */
export function ModelPicker({ target, ...props }: ModelPickerProps) {
  if (!target) return null;
  return (
    <LazySection onClose={props.onClose} fallback={null}>
      <PickerDialog target={target} {...props} />
    </LazySection>
  );
}

/** The hint under the list, of the sentences that apply. */
const hintOf = (...sentences: (string | undefined)[]) => {
  const hint = sentences.filter(Boolean).join(' ');
  return hint ? { hint } : {};
};

function PickerDialog({ target, onSelect, onClose, ownDraftsOf: me }: ModelPickerProps & { target: PickerTarget }) {
  const partialNote = usePartialNote();
  const format = useFormat();
  const { t } = useTranslation('chapters');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    // #409: listModels `name` is queryText(200) on the server; cut at a whole word, silently (a picker's search).
    const timer = setTimeout(() => setSearch(shortenQuery(query, MAX_SEARCH_TEXT).text), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const asked = { sortBy: 'name', sortDir: 'asc', size: 50, ...(search ? { name: search } : {}) } as const;
  const models = useListModels({ state: 'published', ...asked }, { query: { placeholderData: keepPreviousData } });
  const mine = me !== undefined;
  const drafts = useListModels(
    { state: 'draft', ownerId: me!, ...asked },
    { query: { enabled: mine, placeholderData: keepPreviousData } },
  );
  const failed = models.isError || (mine && drafts.isError);
  const pending = models.isPending || (mine && drafts.isPending);
  // The own drafts first: the model just uploaded is among them. One published between the two reads is in both.
  const own = mine ? (drafts.data?.elements ?? []) : [];
  const listed = [...own, ...(models.data?.elements ?? []).filter((m) => !own.some((o) => o.id === m.id))];
  // The chosen model outside the part shown stays in the list while nothing is searched, so it is seen as chosen.
  const chosenId = target.selectedId;
  const outside = chosenId && !search && !pending && !listed.some((m) => m.id === chosenId) ? [chosenId] : [];
  const chosen = useListModelsByIds({ ids: outside }, { query: { enabled: outside.length > 0 } });
  // A draft chosen earlier that is not offered is only said.
  const draft =
    outside.length > 0 ? chosen.data?.find((m) => m.state === 'draft' && !(mine && m.ownerId === me)) : undefined;
  const before = outside.length > 0 ? (chosen.data ?? []).filter((m) => m !== draft) : [];
  const items = [...before, ...listed].flatMap((m) =>
    m.id
      ? [
          {
            id: m.id,
            label: m.name?.trim() || t('common.unnamed'),
            picture: <ModelThumb modelId={m.id} pictureId={m.pictureId} />,
            // Whose it is and when it was uploaded. The listing names no count of areas.
            meta: [
              m.state === 'draft' ? t('list.state.draft') : '',
              m.ownerName,
              m.created ? format.date(m.created) : '',
            ]
              .filter(Boolean)
              .join(' · '),
          },
        ]
      : [],
  );
  // The name of a picked model that a later search no longer lists.
  const [names] = useState(() => new Map<string, string>());
  for (const item of items) names.set(item.id, item.label);
  return (
    <SelectDialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={
        target.subchapterTitle === null
          ? t('editor.picker.titleMain')
          : t('editor.picker.titleSub', { title: target.subchapterTitle })
      }
      closeLabel={t('editor.picker.close')}
      searchLabel={t('editor.picker.search')}
      items={items}
      {...(target.selectedId ? { selectedId: target.selectedId } : {})}
      canSelect={(id) => names.has(id)}
      onSelect={(id) => onSelect({ id, name: names.get(id) ?? '' })}
      cancelLabel={t('editor.picker.cancel')}
      confirmLabel={t('editor.picker.confirm')}
      listLabel={t('editor.picker.list')}
      resultCount={(count) =>
        failed ? t('editor.picker.error') : pending ? t('editor.picker.loading') : t('editor.picker.count', { count })
      }
      note={partialNote(
        'models',
        models.data && { ...models.data, total: models.data.total! + ((mine && drafts.data?.total) || 0) },
        items.length,
      )}
      empty={
        failed
          ? { title: t('editor.picker.error') }
          : pending
            ? { title: t('editor.picker.loading') }
            : search
              ? { title: t('editor.picker.noMatch.title'), description: t('editor.picker.noMatch.text') }
              : {
                  ...(mine
                    ? { title: t('editor.picker.count', { count: 0 }) }
                    : { title: t('editor.picker.empty.title'), description: t('editor.picker.empty.text') }),
                  action: (
                    <a className={linkButtonClass('secondary')} href={MODEL_UPLOAD_HREF}>
                      {t('editor.picker.empty.upload')}
                    </a>
                  ),
                }
      }
      {...hintOf(
        draft && t('editor.picker.draftChosen', { name: draft.name?.trim() || t('common.unnamed') }),
        mine ? '' : t('editor.picker.hint'),
      )}
      onSearchChange={setQuery}
    />
  );
}
