import { useEffect, useRef, useState } from 'react';
import { MAX_USER_QUERY, shortenQuery } from '@mish/api-client';
import { useSearchTeachers } from '@mish/api-client/users';
import { useFullSearchNote, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { isSearchable } from '@mish/access';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { useProblemText } from './common/problem';
import { useDebounced } from './manage';
import styles from './courses.module.css';

const SelectDialog = lazyRetry(() => import('@mish/ui/select-dialog').then((m) => ({ default: m.SelectDialog })));

/** The most owners a course has (CourseUpdate.ownerIds maxItems 50, CRS-031). */
const MAX_OWNERS = 50;
const removeId = (ownerId: string) => `course-owner-remove-${ownerId}`;
const ADD_OWNER_ID = 'course-owner-add';

/**
 * Co-owners of the course (Q15 yes, CRS-024): the owner (or an admin) adds teachers found by name or login
 * (`searchTeachers`, from 3 characters) and removes them; the last one cannot be removed (the button is off, and the
 * server says 400 anyway). Saved with the course.
 */
export function OwnersSection({
  ownerIds,
  ownerName,
  viewerId,
  onChange,
  onNamed,
}: {
  ownerIds: readonly string[];
  ownerName: (id: string) => string;
  viewerId: string;
  onChange: (ownerIds: readonly string[]) => void;
  onNamed: (id: string, name: string) => void;
}) {
  const { t } = useTranslation('courses');
  const fullNote = useFullSearchNote();
  const problemText = useProblemText();
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  // #415: searchTeachers `q` is at most 100 characters (a longer one is a 400); cut silently at a word.
  const search = useDebounced(shortenQuery(query, MAX_USER_QUERY).text);
  const found = useSearchTeachers({ q: search }, { query: { enabled: picking && isSearchable(search) } });
  const last = ownerIds.length <= 1;
  // #385 (as ChapterOrder): the removed row took its focused "Odebrat" with it, so the keyboard moves to the row now in
  // its place (or the one above), and to "Přidat spoluvlastníka" when that one is off (the last owner) – never <body>.
  const removedAtRef = useRef<number | null>(null);
  useEffect(() => {
    const at = removedAtRef.current;
    if (at === null) return;
    removedAtRef.current = null;
    const neighbour = ownerIds[Math.min(at, ownerIds.length - 1)];
    const button = neighbour ? document.getElementById(removeId(neighbour)) : null;
    (button && !button.hasAttribute('disabled') ? button : document.getElementById(ADD_OWNER_ID))?.focus();
  }, [ownerIds]);
  const items = (found.data ?? [])
    .filter((teacher) => !ownerIds.includes(teacher.id))
    .map((teacher) => ({
      id: teacher.id,
      label: teacher.name ?? teacher.login ?? teacher.id,
      ...(teacher.login && teacher.name ? { secondary: teacher.login } : {}),
    }));

  return (
    <section className={styles.section} aria-labelledby="course-owners-title">
      <h3 id="course-owners-title" className={styles.sectionTitle}>
        {t('owners.title')}
      </h3>
      <p className={styles.muted}>{t('owners.help')}</p>
      <ul className={styles.ownerList} aria-label={t('owners.list')}>
        {ownerIds.map((id) => (
          <li key={id} className={styles.ownerRow}>
            <span className={styles.ownerName}>
              {id === viewerId ? t('owners.you', { name: ownerName(id) }) : ownerName(id)}
            </span>
            <Button
              id={removeId(id)}
              variant="quiet"
              isDisabled={last}
              aria-label={t('owners.remove', { name: ownerName(id) })}
              onPress={() => {
                removedAtRef.current = ownerIds.indexOf(id);
                onChange(ownerIds.filter((owner) => owner !== id));
              }}
            >
              {t('owners.removeShort')}
            </Button>
          </li>
        ))}
      </ul>
      {last ? <p className={styles.muted}>{t('owners.lastNote')}</p> : null}
      <div className={styles.actions}>
        <Button
          id={ADD_OWNER_ID}
          variant="secondary"
          isDisabled={ownerIds.length >= MAX_OWNERS}
          onPress={() => {
            setQuery('');
            setPicking(true);
          }}
        >
          {t('owners.add')}
        </Button>
      </div>
      {picking ? (
        <LazySection onClose={() => setPicking(false)} fallback={null}>
          <SelectDialog
            isOpen
            onOpenChange={(open) => !open && setPicking(false)}
            title={t('owners.picker.title')}
            closeLabel={t('picker.close')}
            searchLabel={t('owners.picker.search')}
            items={isSearchable(query) ? items : []}
            onSelect={(id) => {
              const chosen = found.data?.find((teacher) => teacher.id === id);
              if (chosen) {
                onNamed(chosen.id, chosen.name ?? chosen.login ?? chosen.id);
                onChange([...ownerIds, chosen.id]);
              }
              setPicking(false);
            }}
            onSearchChange={setQuery}
            cancelLabel={t('picker.cancel')}
            confirmLabel={t('owners.picker.pick')}
            listLabel={t('owners.picker.list')}
            resultCount={(count) => t('owners.picker.count', { count })}
            note={fullNote(found.data)}
            empty={
              !isSearchable(query)
                ? { title: t('owners.picker.short.title'), description: t('owners.picker.short.text') }
                : found.isError
                  ? { title: t('owners.picker.error'), description: problemText(found.error) }
                  : { title: t('owners.picker.empty.title'), description: t('owners.picker.empty.text') }
            }
            hint={t('owners.picker.hint')}
          />
        </LazySection>
      ) : null}
    </section>
  );
}
