// The "V aplikaci" tab of the link dialog (R59, CH-035): choose a chapter, a model or a quiz of this application and the
// link becomes a plain relative address (`/chapters/{id}` …), the one the reader opens without a page load and Kontrola
// checks for existence. The lists are the ones the pages show (a search by name on the server, 20 at a time).
import { useEffect, useId, useState } from 'react';
import { useParams } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { listChapters } from '@mish/api-client/chapters';
import { listModels } from '@mish/api-client/models';
import { listQuizzes } from '@mish/api-client/quizzes';
import type { InternalTarget, InternalTargetKind } from '@mish/content';
import { usePartialNote, useTranslation } from '@mish/i18n';
import { Select } from '@mish/ui/select';
import { TextField } from '@mish/ui/text-field';
import { targetQuery } from '../common/useLinkTargets';

const SEARCH_DELAY_MS = 250;
const PAGE_SIZE = 20;

export interface ChosenTarget extends InternalTarget {
  /** The name it was chosen by (for the dialog's own confirmation and the suggested link text). */
  name: string;
}

async function findTargets(kind: InternalTargetKind, name: string) {
  const params = { sortBy: 'name', sortDir: 'asc', size: PAGE_SIZE, ...(name ? { name } : {}) } as const;
  const page =
    kind === 'chapter'
      ? await listChapters(params)
      : kind === 'model'
        ? await listModels(params)
        : await listQuizzes(params);
  const elements = (page.elements ?? []).flatMap((e) => (e.id ? [{ id: e.id, name: e.name?.trim() ?? '' }] : []));
  return { total: page.total, elements };
}

export interface InternalLinkPickerProps {
  /** The target the link has now (or the one just chosen). */
  value: InternalTarget | null;
  chosenName: string | undefined;
  onChoose: (target: ChosenTarget) => void;
  /** Shown under the list when the teacher tried to confirm without a target. */
  showRequired: boolean;
}

export function InternalLinkPicker({ value, chosenName, onChoose, showRequired }: InternalLinkPickerProps) {
  const { t } = useTranslation('chapters');
  const [kind, setKind] = useState<InternalTargetKind>(value?.kind ?? 'chapter');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const listId = useId();
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const found = useQuery({
    queryKey: ['link-picker', kind, search],
    queryFn: () => findTargets(kind, search),
    placeholderData: keepPreviousData,
  });
  // CH-070: a draft is said here too, before the link is made.
  const chosenTarget = useQuery({ ...targetQuery(value ?? { kind, id: '' }), enabled: value !== null });
  // The chapter being edited: its link to itself is not a link to a draft its readers would not see.
  const ownId = useParams()['chapterId'];
  const toItself = value?.kind === 'chapter' && value.id === ownId;
  const items = found.data?.elements ?? [];
  const partialNote = usePartialNote();
  const note = partialNote(kind === 'chapter' ? 'chapters' : kind === 'model' ? 'models' : 'quizzes', found.data);
  const label = (name: string) => name || t('common.unnamed');
  return (
    <div className="mish-editor-dialog">
      <Select
        label={t('editor.link.app.kind')}
        placeholder={t('editor.link.app.kind')}
        value={kind}
        onChange={(key) => setKind(key as InternalTargetKind)}
        options={[
          { id: 'chapter', label: t('editor.link.app.kinds.chapter') },
          { id: 'model', label: t('editor.link.app.kinds.model') },
          { id: 'quiz', label: t('editor.link.app.kinds.quiz') },
        ]}
      />
      <TextField label={t('editor.link.app.search')} value={query} onChange={setQuery} />
      {found.isError ? (
        <span role="alert">{t('editor.link.app.failed')}</span>
      ) : (
        <>
          <span role="status" className="mish-editor-targets-count">
            {found.isPending
              ? t('editor.link.app.loading')
              : (note ?? t('editor.link.app.count', { count: items.length }))}
          </span>
          <ul
            id={listId}
            className="mish-editor-targets"
            aria-label={
              kind === 'chapter'
                ? t('editor.link.app.list.chapter')
                : kind === 'model'
                  ? t('editor.link.app.list.model')
                  : t('editor.link.app.list.quiz')
            }
          >
            {items.map((item) => {
              const chosen = value?.kind === kind && value.id === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="mish-editor-target"
                    aria-pressed={chosen}
                    onClick={() => onChoose({ kind, id: item.id, name: label(item.name) })}
                  >
                    {label(item.name)}
                  </button>
                </li>
              );
            })}
          </ul>
          {found.isSuccess && items.length === 0 ? <span>{t('editor.link.app.empty')}</span> : null}
        </>
      )}
      {value ? (
        <>
          <span role="status">{t('editor.link.app.chosen', { name: chosenName ?? value.id })}</span>
          {chosenTarget.data?.state === 'draft' && !toItself ? (
            <span role="status">{t('editor.link.app.draft', { kind: value.kind })}</span>
          ) : null}
        </>
      ) : showRequired ? (
        <span role="alert">{t('editor.link.app.required')}</span>
      ) : null}
    </div>
  );
}
