import { usePartialNote, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Select } from '@mish/ui/select';
import { useScopeLists } from '../results/scopeLists';
import styles from './Overview.module.css';

/** The overview's group / course filter (PV-5, R87); both live in the URL (`?group=`, `?course=`). */
export interface OverviewScopeValue {
  readonly group: string;
  readonly course: string;
}

/**
 * "Zúžit přehled" of the quiz overview (PV-5, ADR 0009 R87, AN-064): Skupina (the teacher's own groups, Q14 B) and Kurz
 * (the courses she owns; the admin any). The API narrows the counts and the question analysis to their students and
 * computes the thresholds over them, so the note says a small group shows "Zatím málo dat". Its own chunk (React.lazy
 * in QuizOverviewPage): `select` and the two lists load with the overview, not with the first paint of its tables.
 */
export default function OverviewScope({
  value,
  admin,
  onChange,
}: {
  value: OverviewScopeValue;
  admin: boolean;
  onChange: (next: OverviewScopeValue) => void;
}) {
  const { t } = useTranslation('quiz-results');
  const lists = useScopeLists({ admin });
  const partialNote = usePartialNote();
  const groupsNote = partialNote('groupsOnly', lists.groupsRead);
  const coursesNote = partialNote('coursesOnly', lists.coursesRead);
  const options = (all: string, items: readonly { id: string; name: string }[], current: string) => {
    const list = [{ id: '', label: all }, ...items.map((i) => ({ id: i.id, label: i.name }))];
    return current && !list.some((o) => o.id === current) ? [...list, { id: current, label: current }] : list;
  };
  return (
    <section aria-labelledby="overview-scope" className={styles.scope}>
      <h2 id="overview-scope" className={styles.visuallyHidden}>
        {t('overview.scope.label')}
      </h2>
      <div className={styles.scopeFields}>
        <Select
          label={t('results.filters.group')}
          placeholder={t('results.filters.anyGroup')}
          description={groupsNote}
          options={options(t('results.filters.anyGroup'), lists.groups, value.group)}
          selectedKey={value.group}
          onSelectionChange={(key) => onChange({ ...value, group: key === null ? '' : String(key) })}
        />
        <Select
          label={t('results.filters.course')}
          placeholder={t('results.filters.anyCourse')}
          description={coursesNote}
          options={options(t('results.filters.anyCourse'), lists.courses, value.course)}
          selectedKey={value.course}
          onSelectionChange={(key) => onChange({ ...value, course: key === null ? '' : String(key) })}
        />
        {value.group || value.course ? (
          <Button variant="secondary" onPress={() => onChange({ group: '', course: '' })}>
            {t('overview.scope.clear')}
          </Button>
        ) : null}
      </div>
      {value.group || value.course ? <p className={styles.note}>{t('overview.scope.note')}</p> : null}
    </section>
  );
}
