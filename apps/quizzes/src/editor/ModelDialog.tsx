import { useEffect, useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { useListModels } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import styles from './Editor.module.css';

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
  const items = (models.data?.elements ?? []).flatMap((m) =>
    m.id ? [{ id: m.id, label: m.name?.trim() || t('common.unnamed') }] : [],
  );
  return (
    <SelectDialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('picker.title')}
      closeLabel={t('picker.close')}
      searchLabel={t('picker.search')}
      items={items}
      {...(selectedId ? { selectedId } : {})}
      onSelect={(id) => onSelect({ id, name: items.find((item) => item.id === id)?.label ?? '' })}
      cancelLabel={t('picker.cancel')}
      confirmLabel={t('picker.confirm')}
      listLabel={t('picker.list')}
      resultCount={(count) => t('picker.count', { count })}
      empty={{
        title: t('picker.empty.title'),
        description: t('picker.empty.text'),
        action: (
          <a className={styles.quietLink} href={MODEL_UPLOAD_HREF}>
            {t('picker.empty.upload')}
          </a>
        ),
      }}
      hint={t('picker.hint')}
      onSearchChange={setQuery}
    />
  );
}
