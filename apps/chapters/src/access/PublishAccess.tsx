import { useEffect, useState } from 'react';
import { useListChapterAccessGrants } from '@mish/api-client/chapters';
import { useFullSearchNote, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Chip } from '@mish/ui/chip';
import { DateField } from '@mish/ui/date-field';
import { Notification } from '@mish/ui/notification';
import { Select } from '@mish/ui/select';
import { SelectDialog } from '@mish/ui/select-dialog';
import { useGroupSearch, useStudentSearch } from '@mish/access';
import { useProblemText } from '../common/problem';
import type { ChoiceProblem, Chosen, PublishChoice } from './publish-choice';
import styles from './PublishAccess.module.css';

const isAudience = (key: unknown): key is PublishChoice['audience'] =>
  key === 'all-authenticated' || key === 'selected';

/**
 * "Komu kapitolu zpřístupnit" in the publish dialog (#248, CRS-023): all signed-in users (default) or selected groups
 * and students, optionally from–to. The pickers are the ones of the access panel's form (group search, student search).
 * Its own chunk, loaded when the dialog opens (the editor's first load does not grow). A draft that already has grants
 * shows them: they stay; a direct "all signed-in" grant makes "selected" impossible (409 ACCESS_ALL_EXISTS) – said here
 * before publishing, removed in the access panel (nothing is deleted silently).
 */
export default function PublishAccess({
  chapterId,
  value,
  onChange,
  problem,
  onBlockedChange,
}: {
  /** The stored chapter (a draft being edited); none for a new chapter (it has no grants). */
  chapterId: string | undefined;
  value: PublishChoice;
  onChange: (next: PublishChoice) => void;
  problem: ChoiceProblem | null;
  /** "Selected" is impossible now (a direct "all signed-in" grant exists, 409): the dialog does not confirm it. */
  onBlockedChange?: (blocked: boolean) => void;
}) {
  const { t } = useTranslation('access');
  const fullNote = useFullSearchNote();
  const problemText = useProblemText();
  const [picking, setPicking] = useState<null | 'group' | 'student'>(null);
  const [groupQuery, setGroupQuery] = useState('');
  const [studentQuery, setStudentQuery] = useState('');
  const groupSearch = useGroupSearch(groupQuery, picking === 'group');
  const found = useStudentSearch(studentQuery, picking === 'student');
  const existing = useListChapterAccessGrants(chapterId ?? '', { query: { enabled: Boolean(chapterId) } });
  const grants = existing.data ?? [];
  const hasAll = grants.some((g) => g.origin.type === 'direct' && g.target.type === 'all-authenticated');
  const blocked = value.audience === 'selected' && hasAll;
  useEffect(() => onBlockedChange?.(blocked), [blocked, onBlockedChange]);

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
  const problemMessage =
    problem === 'none-chosen' ? t('publish.required') : problem === 'too-many' ? t('publish.max') : null;

  return (
    <div className={styles.access}>
      <h3 className={styles.title}>{t('publish.title')}</h3>
      <Select
        label={t('publish.audience')}
        placeholder={t('publish.audiences.all')}
        options={[
          { id: 'all-authenticated', label: t('publish.audiences.all') },
          { id: 'selected', label: t('publish.audiences.selected') },
        ]}
        selectedKey={value.audience}
        onSelectionChange={(key) => {
          if (isAudience(key)) onChange({ ...value, audience: key });
        }}
      />

      {value.audience === 'selected' ? (
        <>
          {hasAll ? (
            <Notification tone="warning" title={t('publish.allExists.title')}>
              {t('publish.allExists.text')}
            </Notification>
          ) : null}
          <div className={styles.buttons}>
            <Button
              variant="secondary"
              onPress={() => {
                setGroupQuery('');
                setPicking('group');
              }}
            >
              {t('publish.addGroup')}
            </Button>
            <Button
              variant="secondary"
              onPress={() => {
                setStudentQuery('');
                setPicking('student');
              }}
            >
              {t('publish.addStudent')}
            </Button>
          </div>
          {chosen.length === 0 ? (
            <p className={styles.muted}>{t('publish.noneChosen')}</p>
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
              label={t('add.from')}
              value={value.from}
              onChange={(from) => onChange({ ...value, from })}
              {...(problem === 'invalid' ? { errorMessage: t('add.invalid') } : {})}
            />
            <DateField
              label={t('add.to')}
              value={value.to}
              onChange={(to) => onChange({ ...value, to })}
              description={t('add.intervalHelp')}
              {...(problem === 'order' ? { errorMessage: t('add.order') } : {})}
            />
          </div>
        </>
      ) : null}

      {grants.length > 0 ? <p className={styles.muted}>{t('publish.existing', { count: grants.length })}</p> : null}
      <p className={styles.muted}>{t('publish.quizzes')}</p>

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
