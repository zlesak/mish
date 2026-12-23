import { useEffect, useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { useListModels } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import links from './links.module.css';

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
  const items = (models.data?.elements ?? []).flatMap((m) =>
    m.id ? [{ id: m.id, label: m.name?.trim() || t('common.unnamed') }] : [],
  );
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
      onSelect={(id) => onSelect({ id, name: items.find((item) => item.id === id)?.label ?? '' })}
      cancelLabel={t('editor.picker.cancel')}
      confirmLabel={t('editor.picker.confirm')}
      listLabel={t('editor.picker.list')}
      resultCount={(count) => t('editor.picker.count', { count })}
      empty={{
        title: t('editor.picker.empty.title'),
        description: t('editor.picker.empty.text'),
        action: (
          <a className={links.quietLink} href={MODEL_UPLOAD_HREF}>
            {t('editor.picker.empty.upload')}
          </a>
        ),
      }}
      hint={t('editor.picker.hint')}
      onSearchChange={setQuery}
    />
  );
}
