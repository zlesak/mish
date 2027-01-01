import { useEffect, useState } from 'react';
import { useListChapterAccessGrants } from '@mish/api-client/chapters';
import { useFormat, useFullSearchNote, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Chip } from '@mish/ui/chip';
import { DateField } from '@mish/ui/date-field';
import { Notification } from '@mish/ui/notification';
import { Select } from '@mish/ui/select';
import { SelectDialog } from '@mish/ui/select-dialog';
import { Skeleton } from '@mish/ui/skeleton';
import { intervalToUtc, useGroupSearch, useStudentSearch } from '@mish/access';
import { useProblemText } from '../common/problem';
import { intervalLabel, targetLabel } from '../reader/access-grants';
import {
  audienceOf,
  hasDirectAll,
  openToAll,
  PUBLISH_FROM_ID,
  PUBLISH_TO_ID,
  readersOf,
  type ChapterReaders,
  type ChoiceProblem,
  type Chosen,
} from './publish-choice';
import type { PublishChoice } from './publish-choice';
import styles from './PublishAccess.module.css';

const isAudience = (key: unknown): key is NonNullable<PublishChoice['audience']> =>
  key === 'none' || key === 'all-authenticated' || key === 'selected';

/**
 * "Komu kapitolu zpřístupnit" in the publish dialog (#248, CRS-023): nobody yet, all signed-in users or selected
 * groups and students, optionally from–to. It starts from the access the chapter has and says who will read the chapter. The pickers are the ones of the access panel's form (group search, student search).
 * Its own chunk, loaded when the dialog opens (the editor's first load does not grow). The grants a draft already has
 * stay (they are read anew on each opening; until then nothing can be confirmed); a direct "all signed-in" grant makes "selected" impossible (409 ACCESS_ALL_EXISTS) – said here
 * before publishing, removed in the access panel (nothing is deleted silently).
 */
export default function PublishAccess({
  chapterId,
  value,
  onChange,
  problem,
  onReadersChange,
}: {
  /** The stored chapter (a draft being edited); none for a new chapter (it has no grants). */
  chapterId: string | undefined;
  value: PublishChoice;
  onChange: (next: PublishChoice) => void;
  problem: ChoiceProblem | null;
  /**
   * The chapter's access as just read; null while the dialog must not be confirmed: it is being read, could not be
   * read, or "selected" is impossible (a direct "all signed-in" grant exists, 409).
   */
  onReadersChange: (readers: ChapterReaders | null) => void;
}) {
  const { t } = useTranslation('access');
  const format = useFormat();
  const fullNote = useFullSearchNote();
  const problemText = useProblemText();
  const [picking, setPicking] = useState<null | 'group' | 'student'>(null);
  const [groupQuery, setGroupQuery] = useState('');
  const [studentQuery, setStudentQuery] = useState('');
  const groupSearch = useGroupSearch(groupQuery, picking === 'group');
  const found = useStudentSearch(studentQuery, picking === 'student');
  // Never from the cache alone: a grant added since (the access panel, a course) must be known before confirming.
  const existing = useListChapterAccessGrants(chapterId ?? '', {
    query: { enabled: Boolean(chapterId), refetchOnMount: 'always' },
  });
  const failed = Boolean(chapterId) && existing.isError;
  const loading = Boolean(chapterId) && !failed && !existing.isFetchedAfterMount;
  const grants = existing.data ?? [];
  const readers = readersOf(grants);
  const audience = audienceOf(value, readers);
  const blocked = audience === 'selected' && hasDirectAll(grants);
  const ready = !loading && !failed && !blocked;
  const { keeps, fallback, nobody } = readers;
  useEffect(() => {
    onReadersChange(ready ? { keeps, fallback, nobody } : null);
    return () => onReadersChange(null);
  }, [ready, keeps, fallback, nobody, onReadersChange]);

  const add = (list: 'groups' | 'students', item: Chosen) => {
    if (value[list].some((x) => x.id === item.id)) return;
    onChange({ ...value, [list]: [...value[list], item] });
  };
  const remove = (list: 'groups' | 'students', id: string) =>
    onChange({ ...value, [list]: value[list].filter((x) => x.id !== id) });

  const groupItems = (groupSearch.data?.elements ?? []).flatMap((g) =>
    g.id ? [{ id: g.id, label: g.name ?? '' }] : [],
  );
  const studentItems = (found.data ?? []).map((s) => ({
    id: s.id,
    label: s.name ?? s.login ?? s.id,
    ...(s.login && s.name ? { secondary: s.login } : {}),
  }));
  const chosen = [
    ...value.groups.map((g) => ({ list: 'groups' as const, item: g, label: t('target.group', { name: g.name }) })),
    ...value.students.map((s) => ({ list: 'students' as const, item: s, label: t('target.user', { name: s.name }) })),
  ];
  // Who reads right after publishing, and apart from them the access that does not apply now.
  const readersSentence = () => {
    if (audience === 'none' && !keeps) return t('publish.nobody');
    const spoken = (label: string, when: { validFrom?: string | null; validTo?: string | null }) =>
      when.validFrom || when.validTo ? `${label} (${intervalLabel(t, format, when)})` : label;
    // "All" on top of one that opens the chapter now adds nothing.
    const addsAll = audience === 'all-authenticated' && !openToAll(grants);
    const unlimited = grants.some((g) => g.active && g.target.type === 'all-authenticated' && !g.validTo);
    if (addsAll || unlimited) return t('publish.everybody');
    const days = intervalToUtc(value.from, value.to);
    const when: { validFrom?: string | null; validTo?: string | null } = days.ok ? days : {};
    const added = audience === 'selected' ? chosen : [];
    const nowIso = new Date().toISOString();
    const applies = (!when.validFrom || when.validFrom <= nowIso) && (!when.validTo || when.validTo >= nowIso);
    const all = [
      ...grants.map((g) => ({ text: spoken(targetLabel(t, g), g), now: Boolean(g.active) })),
      ...added.map(({ label }) => ({ text: spoken(label, when), now: applies })),
    ];
    const list = (now: boolean) => [...new Set(all.filter((x) => x.now === now).map((x) => x.text))].join(', ');
    const [who, off] = [list(true), list(false)];
    if (!who) return off ? t('publish.nobodyNow', { who: off }) : null;
    const said = t('publish.readers', { who });
    return off ? `${said} ${t('publish.notNow', { who: off })}` : said;
  };
  const problemMessage =
    problem === 'none-chosen' ? t('publish.required') : problem === 'too-many' ? t('publish.max') : null;

  const sentence = readersSentence();
  const unfinished = (field: 'from' | 'to') =>
    problem === `unfinished-${field}` || problem === 'unfinished-both' ? t('common:date.unfinished') : null;
  const fromError = unfinished('from') ?? (problem === 'invalid' ? t('add.invalid') : null);
  const toError = unfinished('to') ?? (problem === 'order' ? t('add.order') : null);

  return (
    <div className={styles.access}>
      <h3 className={styles.title}>{t('publish.title')}</h3>
      {loading ? <Skeleton label={t('loading')} rows={2} /> : null}
      {failed ? (
        <>
          <Notification tone="warning" title={t('error')}>
            {problemText(existing.error)}
          </Notification>
          <div className={styles.buttons}>
            <Button variant="secondary" isPending={existing.isFetching} onPress={() => void existing.refetch()}>
              {t('retry')}
            </Button>
          </div>
        </>
      ) : null}
      {loading || failed ? null : (
        <>
          <Select
            label={t('publish.audience')}
            placeholder={t('publish.audiences.none')}
            options={[
              ...(fallback === 'none' ? [{ id: 'none', label: t('publish.audiences.none') }] : []),
              { id: 'all-authenticated', label: t('publish.audiences.all') },
              { id: 'selected', label: t('publish.audiences.selected') },
            ]}
            value={audience}
            onChange={(key) => {
              if (isAudience(key)) onChange({ ...value, audience: key });
            }}
          />

          {audience === 'selected' ? (
            <>
              {blocked ? (
                <Notification tone="warning" title={t('publish.allExists.title')}>
                  {t('publish.allExists.text')}
                </Notification>
              ) : null}
              <div className={styles.buttons}>
                <Button
                  variant="quiet"
                  onPress={() => {
                    setGroupQuery('');
                    setPicking('group');
                  }}
                >
                  {t('publish.addGroup')}
                </Button>
                <Button
                  variant="quiet"
                  onPress={() => {
                    setStudentQuery('');
                    setPicking('student');
                  }}
                >
                  {t('publish.addStudent')}
                </Button>
              </div>
              {chosen.length === 0 ? (
                keeps ? null : (
                  <p className={styles.muted}>{t('publish.noneChosen')}</p>
                )
              ) : (
                <ul className={styles.chosen} aria-label={t('publish.chosen')}>
                  {chosen.map(({ list, item, label }) => (
                    <li key={`${list}:${item.id}`}>
                      <Chip
                        label={label}
                        removeLabel={t('publish.removeChosen', { target: label })}
                        onRemove={() => remove(list, item.id)}
                      />
                    </li>
                  ))}
                </ul>
              )}
              {problemMessage ? (
                <p role="alert" className={styles.error}>
                  {problemMessage}
                </p>
              ) : null}
              <div className={styles.dates}>
                <DateField
                  id={PUBLISH_FROM_ID}
                  label={t('add.from')}
                  value={value.from}
                  onChange={(from) => onChange({ ...value, from })}
                  {...(fromError ? { errorMessage: fromError } : {})}
                />
                <DateField
                  id={PUBLISH_TO_ID}
                  label={t('add.to')}
                  value={value.to}
                  onChange={(to) => onChange({ ...value, to })}
                  description={t('add.intervalHelp')}
                  {...(toError ? { errorMessage: toError } : {})}
                />
              </div>
            </>
          ) : null}

          {blocked || !sentence ? null : <p className={styles.sentence}>{sentence}</p>}
          {grants.length > 0 ? <p className={styles.muted}>{t('publish.existing', { count: grants.length })}</p> : null}
          <p className={styles.muted}>{t('publish.quizzes')}</p>
        </>
      )}

      {picking === 'group' ? (
        <SelectDialog
          isOpen
          onOpenChange={(open) => !open && setPicking(null)}
          title={t('groupPicker.title')}
          closeLabel={t('picker.close')}
          searchLabel={t('groupPicker.search')}
          items={groupItems}
          onSelect={(id) => {
            const group = groupItems.find((g) => g.id === id);
            if (group) add('groups', { id: group.id, name: group.label });
            setPicking(null);
          }}
          onSearchChange={setGroupQuery}
          cancelLabel={t('picker.cancel')}
          confirmLabel={t('picker.pick')}
          listLabel={t('groupPicker.list')}
          resultCount={(count) => t('groupPicker.count', { count })}
          empty={
            groupSearch.isError
              ? { title: t('groupPicker.error'), description: problemText(groupSearch.error) }
              : { title: t('groupPicker.empty.title'), description: t('groupPicker.empty.text') }
          }
          hint={t('groupPicker.hint')}
        />
      ) : null}
      {picking === 'student' ? (
        <SelectDialog
          isOpen
          onOpenChange={(open) => !open && setPicking(null)}
          title={t('picker.title')}
          closeLabel={t('picker.close')}
          searchLabel={t('picker.search')}
          items={found.searchable ? studentItems : []}
          onSelect={(id) => {
            const student = found.data?.find((s) => s.id === id);
            if (student) add('students', { id: student.id, name: student.name ?? student.login ?? student.id });
            setPicking(null);
          }}
          onSearchChange={setStudentQuery}
          cancelLabel={t('picker.cancel')}
          confirmLabel={t('picker.pick')}
          listLabel={t('picker.list')}
          resultCount={(count) => t('picker.count', { count })}
          note={found.searchable ? fullNote(found.data) : undefined}
          empty={
            !found.searchable
              ? { title: t('picker.short.title'), description: t('picker.short.text') }
              : found.isError
                ? { title: t('picker.error'), description: problemText(found.error) }
                : { title: t('picker.empty.title'), description: t('picker.empty.text') }
          }
          hint={t('picker.hint')}
        />
      ) : null}
    </div>
  );
}
