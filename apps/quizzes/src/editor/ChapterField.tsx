import { useEffect, useId, useState } from 'react';
import { keepPreviousData, useQueries } from '@tanstack/react-query';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { getGetChapterSummaryQueryOptions, useListChapters } from '@mish/api-client/chapters';
import { useFormat, usePartialNote, useTranslation } from '@mish/i18n';
import { ModelThumb } from '@mish/remote-kit/model-thumb';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { Field } from './fields';
import { useViewer } from '../common/viewer';
import styles from './Editor.module.css';

// The dialog of the model picker (ModelDialog): loaded when first opened, never with the editor page.
const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

const NO_CHAPTER = '__none__';
const SEARCH_DELAY_MS = 250;

export interface ChapterChoice {
  id: string;
  name: string;
}

export interface ChapterFieldProps {
  /** The linked chapter; null = "Bez kapitoly". */
  chapter: ChapterChoice | null;
  errorMessage?: string | undefined;
  /** The chapter the stored quiz is joined to: it stays on offer, also when it is no longer the caller's to join. */
  joined?: ChapterChoice | undefined;
  onChange: (chapter: ChapterChoice | null) => void;
}

/**
 * "Spjatá kapitola": what is linked, on a button that opens the choice of a chapter by its name over the server's search
 * (there may be hundreds, #719).
 */
export function ChapterField({ chapter, errorMessage, joined, onChange }: ChapterFieldProps) {
  const { t } = useTranslation('quiz-editor');
  const id = useId();
  const [open, setOpen] = useState(false);
  const describedBy = errorMessage ? `${id}-hint ${id}-error` : `${id}-hint`;
  return (
    <Field pointer="/chapterId">
      <div className={styles.fieldset}>
        <span id={`${id}-label`} className={styles.label}>
          {t('basics.chapter')}
        </span>
        <button
          type="button"
          id={id}
          className={`${styles.control} ${styles.chooser}`}
          aria-haspopup="dialog"
          aria-labelledby={`${id}-label ${id}`}
          aria-describedby={describedBy}
          data-invalid={errorMessage ? true : undefined}
          // WebKit does not focus a clicked button: the dialog would give the focus back to the page (#724).
          onClick={(event) => {
            event.currentTarget.focus();
            setOpen(true);
          }}
        >
          {chapter?.name ?? t('basics.chapterNone')}
        </button>
        <p id={`${id}-hint`} className={styles.hint}>
          {t('basics.chapterHint')}
        </p>
        {errorMessage ? (
          <p id={`${id}-error`} className={styles.error}>
            {errorMessage}
          </p>
        ) : null}
      </div>
      {open ? (
        <LazySection onClose={() => setOpen(false)} fallback={null}>
          <Picker chapter={chapter} joined={joined} onChange={onChange} onClose={() => setOpen(false)} />
        </LazySection>
      ) : null}
    </Field>
  );
}

function Picker({
  chapter,
  joined,
  onChange,
  onClose,
}: Omit<ChapterFieldProps, 'errorMessage'> & { onClose: () => void }) {
  const { t } = useTranslation('quiz-editor');
  const partialNote = usePartialNote();
  const format = useFormat();
  const { isAdmin } = useViewer();
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    // #409: listChapters `name` is queryText(200) on the server; cut at a whole word, silently (a picker's search).
    const timer = setTimeout(() => setSearch(shortenQuery(query, MAX_SEARCH_TEXT).text), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const found = useListChapters(
    // QZ-091: only the chapters the caller may join.
    { size: 50, sortBy: 'name', sortDir: 'asc', shareable: true, ...(search ? { name: search } : {}) },
    { query: { placeholderData: keepPreviousData } },
  );
  const listed = (found.data?.elements ?? []).flatMap((c) =>
    c.id
      ? [
          {
            id: c.id,
            label: c.name ?? c.id,
            // The picture of its main model (CH-055), who wrote it and when it was last changed.
            picture: <ModelThumb modelId={c.mainModelId ?? ''} pictureId={c.mainModelPictureId} />,
            meta: [c.ownerName, c.updated ? format.date(c.updated) : ''].filter(Boolean).join(' · '),
          },
        ]
      : [],
  );
  // Without a search: "Bez kapitoly" first, and the linked and the stored chapter also when the part shown does not
  // hold them (the stored one may be somebody else's). They stay when the list does not arrive: the quiz can always be
  // unlinked.
  const added = search
    ? []
    : [chapter, joined?.id === chapter?.id ? undefined : joined].flatMap((c) =>
        c && !listed.some((l) => l.id === c.id) ? [{ id: c.id, label: c.name }] : [],
      );
  const items = search ? listed : [{ id: NO_CHAPTER, label: t('basics.chapterNone') }, ...added, ...listed];
  // The part shown is of the chapters the caller may join: a foreign one added on top is not among their `total`.
  const more = (found.data?.total ?? 0) > listed.length;
  const rights = useQueries({
    queries: added.map((c) => getGetChapterSummaryQueryOptions(c.id, { query: { enabled: more && !isAdmin } })),
  });
  const ofTotal = listed.length + added.filter((_, i) => isAdmin || rights[i]?.data?.myRight != null).length;
  // The name of a picked chapter that a later search no longer lists.
  const [names] = useState(() => new Map<string, string>());
  for (const item of items) names.set(item.id, item.label);
  const count = added.length + listed.length;
  return (
    <SelectDialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('chapterPicker.title')}
      closeLabel={t('chapterPicker.close')}
      searchLabel={t('chapterPicker.search')}
      items={items}
      selectedId={chapter?.id ?? NO_CHAPTER}
      onSelect={(id) => onChange(id === NO_CHAPTER ? null : { id, name: names.get(id) ?? id })}
      cancelLabel={t('chapterPicker.cancel')}
      confirmLabel={t('chapterPicker.confirm')}
      listLabel={t('chapterPicker.list')}
      resultCount={() =>
        found.isError
          ? t('chapterPicker.error')
          : found.isPending
            ? t('chapterPicker.loading')
            : t('chapterPicker.count', { count })
      }
      // With "Bez kapitoly" in the list there is no empty state to show the failure, so the note does.
      // Why other chapters are not here; the admin is offered all of them.
      {...(isAdmin ? null : { hint: t('chapterPicker.onlyOwn') })}
      note={found.isError && !search ? t('chapterPicker.error') : partialNote('chapters', found.data, ofTotal)}
      empty={
        found.isError
          ? { title: t('chapterPicker.error') }
          : found.isPending
            ? { title: t('chapterPicker.loading') }
            : { title: t('chapterPicker.empty.title'), description: t('chapterPicker.empty.text') }
      }
      onSearchChange={setQuery}
    />
  );
}
