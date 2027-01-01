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

/** Where the models remote takes uploads (its route `new`; the shell mounts it at /models). */
const MODEL_UPLOAD_HREF = '/models/new';
const SEARCH_DELAY_MS = 250;

export interface ModelDialogProps {
  isOpen: boolean;
  selectedId?: string;
  onSelect: (model: { id: string; name: string }) => void;
  onClose: () => void;
}

/**
 * Choosing the model of a texture question (#46, board KvizStavy): only published models are offered (a draft cannot
 * be in a published quiz, MODEL_NOT_PUBLISHED), searched by name on the server, with the way to upload one when there
 * is none.
 */
export function ModelDialog(props: ModelDialogProps) {
  if (!props.isOpen) return null;
  return (
    <LazySection onClose={props.onClose} fallback={null}>
      <Picker {...props} />
    </LazySection>
  );
}

function Picker({ selectedId, onSelect, onClose }: ModelDialogProps) {
  const partialNote = usePartialNote();
  const format = useFormat();
  const { t } = useTranslation('quiz-editor');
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
  const chosenId = selectedId;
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
      title={t('picker.title')}
      closeLabel={t('picker.close')}
      searchLabel={t('picker.search')}
      items={items}
      {...(selectedId ? { selectedId } : {})}
      canSelect={(id) => names.has(id)}
      onSelect={(id) => onSelect({ id, name: names.get(id) ?? '' })}
      cancelLabel={t('picker.cancel')}
      confirmLabel={t('picker.confirm')}
      listLabel={t('picker.list')}
      resultCount={(count) =>
        models.isError ? t('picker.error') : models.isPending ? t('picker.loading') : t('picker.count', { count })
      }
      note={partialNote('models', models.data, items.length)}
      empty={
        models.isError
          ? { title: t('picker.error') }
          : models.isPending
            ? { title: t('picker.loading') }
            : search
              ? { title: t('picker.noMatch.title'), description: t('picker.noMatch.text') }
              : {
                  title: t('picker.empty.title'),
                  description: t('picker.empty.text'),
                  action: (
                    <a className={linkButtonClass('secondary')} href={MODEL_UPLOAD_HREF}>
                      {t('picker.empty.upload')}
                    </a>
                  ),
                }
      }
      hint={
        draft
          ? `${t('picker.draftChosen', { name: draft.name?.trim() || t('common.unnamed') })} ${t('picker.hint')}`
          : t('picker.hint')
      }
      onSearchChange={setQuery}
    />
  );
}
