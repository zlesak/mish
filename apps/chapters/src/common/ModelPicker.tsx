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
}

/**
 * Choosing a model for the chapter or a subchapter (#50, board KStavy "Výběr modelu"): only published models (a draft
 * cannot go into a chapter, MODEL_NOT_PUBLISHED at publishing), searched on the server by name, with the way to upload
 * one when there is none.
 */
export function ModelPicker({ target, onSelect, onClose }: ModelPickerProps) {
  if (!target) return null;
  return (
    <LazySection onClose={onClose} fallback={null}>
      <PickerDialog target={target} onSelect={onSelect} onClose={onClose} />
    </LazySection>
  );
}

function PickerDialog({ target, onSelect, onClose }: ModelPickerProps & { target: PickerTarget }) {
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
  const models = useListModels(
    { state: 'published', sortBy: 'name', sortDir: 'asc', size: 50, ...(search ? { name: search } : {}) },
    { query: { placeholderData: keepPreviousData } },
  );
  const listed = models.data?.elements ?? [];
  // The chosen model outside the part shown stays in the list while nothing is searched, so it is seen as chosen.
  const chosenId = target.selectedId;
  const outside = chosenId && !search && models.data && !listed.some((m) => m.id === chosenId) ? [chosenId] : [];
  const chosen = useListModelsByIds({ ids: outside }, { query: { enabled: outside.length > 0 } });
  // A draft chosen earlier is no choice (none can be published with it): it is only said.
  const draft = outside.length > 0 ? chosen.data?.find((m) => m.state === 'draft') : undefined;
  const before = outside.length > 0 ? (chosen.data ?? []).filter((m) => m !== draft) : [];
  const items = [...before, ...listed].flatMap((m) =>
    m.id
      ? [
          {
            id: m.id,
            label: m.name?.trim() || t('common.unnamed'),
            picture: <ModelThumb modelId={m.id} pictureId={m.pictureId} />,
            // Who uploaded it and when. The listing names no count of areas.
            meta: [m.creatorName, m.created ? format.date(m.created) : ''].filter(Boolean).join(' · '),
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
        models.isError
          ? t('editor.picker.error')
          : models.isPending
            ? t('editor.picker.loading')
            : t('editor.picker.count', { count })
      }
      note={partialNote('models', models.data, items.length)}
      empty={
        models.isError
          ? { title: t('editor.picker.error') }
          : models.isPending
            ? { title: t('editor.picker.loading') }
            : search
              ? { title: t('editor.picker.noMatch.title'), description: t('editor.picker.noMatch.text') }
              : {
                  title: t('editor.picker.empty.title'),
                  description: t('editor.picker.empty.text'),
                  action: (
                    <a className={linkButtonClass('secondary')} href={MODEL_UPLOAD_HREF}>
                      {t('editor.picker.empty.upload')}
                    </a>
                  ),
                }
      }
      hint={
        draft
          ? `${t('editor.picker.draftChosen', { name: draft.name?.trim() || t('common.unnamed') })} ${t('editor.picker.hint')}`
          : t('editor.picker.hint')
      }
      onSearchChange={setQuery}
    />
  );
}
