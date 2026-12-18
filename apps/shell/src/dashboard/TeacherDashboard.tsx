import { useFormat, useTranslation } from '@mish/i18n';
import type { QuickChapter } from '@mish/api-client/chapters';
import type { QuickQuiz } from '@mish/api-client/quizzes';
import actions from '../layout/actions.module.css';
import { Block, blockState, ButtonLink, Item } from './Block';
import { CoursesBlock } from './CoursesBlock';
import { limits, useQuizOverview, useTeacherData } from './data';
import styles from './Dashboard.module.css';
import { links } from './links';

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);

/** One quiz that students submitted: how many, the average and the worst question (its own request, ≤ 2 rows). */
function SubmittedRow({
  quizId,
  name,
  latest,
  withOverview,
}: {
  quizId: string;
  name: string;
  latest: string | null | undefined;
  withOverview: boolean;
}) {
  const { t } = useTranslation('dashboard');
  const format = useFormat();
  // The hook is called for every row (a fixed number of rows); a row past the limit has it disabled and asks nothing.
  const overview = useQuizOverview(quizId, withOverview);
  const data = overview.data;
  let title = name;
  const parts: string[] = [];
  if (data) {
    title = t('submitted.count', { name, count: data.attemptCount });
    if (data.averagePercentage !== null)
      parts.push(
        t('submitted.average', { percentage: format.percentage(data.averagePercentage, { wholeDown: true }) }),
      );
    const worst = data.questions.reduce<{ index: number; share: number } | null>(
      (acc, question, index) =>
        acc === null || question.correctShare < acc.share ? { index, share: question.correctShare } : acc,
      null,
    );
    if (worst !== null)
      parts.push(
        t('submitted.worst', {
          number: worst.index + 1,
          percentage: format.percentage(worst.share * 100, { wholeDown: true }),
        }),
      );
  }
  if (parts.length === 0 && latest) parts.push(t('submitted.last', { when: format.dateTime(latest) }));
  return (
    <Item
      name={title}
      meta={parts.join(' · ')}
      action={
        <ButtonLink href={links.quizResults(quizId)} label={t('linkLabel', { action: t('submitted.results'), name })}>
          {t('submitted.results')}
        </ButtonLink>
      }
    />
  );
}

type Draft = { kind: 'chapter' | 'quiz'; id: string; name: string; updated: string | null | undefined };
const draftOf = (kind: Draft['kind'], e: QuickChapter | QuickQuiz): Draft => ({
  kind,
  id: e.id ?? '',
  name: e.name ?? '',
  updated: e.updated,
});

/** A row of "Vyžaduje pozornost": a quiz with findings or a chapter with broken area links (the stored count). */
type Problem = Draft & { count: number };
const problemOf = (kind: Problem['kind'], e: (QuickChapter | QuickQuiz) & { issueCount?: number }): Problem => ({
  ...draftOf(kind, e),
  count: e.issueCount ?? 0,
});

/**
 * The teacher's overview (NAV-005, QZ-047, CH-039, NAV-010, R55): at most 8 calls, four blocks ("Moje kurzy", PV-4, the
 * last), each with its own state. The quick actions (`TeacherActions`) sit in the page header, to the right of the
 * greeting.
 */
export function TeacherDashboard() {
  const { t } = useTranslation('dashboard');
  const format = useFormat();
  const q = useTeacherData();

  const drafts = blockState([q.draftChapters, q.draftQuizzes], () =>
    [
      ...(q.draftChapters.data?.elements ?? []).map((c) => draftOf('chapter', c)),
      ...(q.draftQuizzes.data?.elements ?? []).map((z) => draftOf('quiz', z)),
    ]
      .sort((a, b) => time(b.updated) - time(a.updated))
      .slice(0, limits.shown),
  );

  // Students' results on the teacher's quizzes (`learnersOnly`, #395: staff trials are left out by the server, as in the
  // overview, ASM-060), newest first, one row per quiz. The teacher's own result is skipped too (a student mark from
  // before a role change; the listing's `self` access holds it).
  const submitted = blockState([q.results], () => {
    const rows: { quizId: string; name: string; latest: string | null | undefined }[] = [];
    for (const r of q.results.data?.elements ?? []) {
      if (r.userId === q.userId || rows.some((row) => row.quizId === r.quizId)) continue;
      rows.push({ quizId: r.quizId, name: r.name ?? '', latest: r.created });
      if (rows.length === limits.shown) break;
    }
    return rows;
  });

  // "Vyžaduje pozornost" (NAV-010): the newest problems of both listings, and their totals from the listings themselves
  // (a page holds five rows; the rest is behind "Zobrazit všechny (N)").
  const attention = blockState([q.issues, q.chapterIssues], () => ({
    rows: [
      ...(q.chapterIssues.data?.elements ?? []).map((c) => problemOf('chapter', c)),
      ...(q.issues.data?.elements ?? []).map((z) => problemOf('quiz', z)),
    ]
      .sort((a, b) => time(b.updated) - time(a.updated))
      .slice(0, limits.shown),
    quizzes: q.issues.data?.total ?? 0,
    chapters: q.chapterIssues.data?.total ?? 0,
  }));

  return (
    <div className={styles.grid}>
      <Block
        title={t('drafts.title')}
        state={drafts}
        isEmpty={(items) => items.length === 0}
        empty={<p>{t('drafts.empty')}</p>}
      >
        {(items) => (
          <>
            <ul className={styles.list}>
              {items.map((d) => {
                const name =
                  d.kind === 'chapter' ? t('drafts.chapter', { name: d.name }) : t('drafts.quiz', { name: d.name });
                return (
                  <Item
                    key={`${d.kind}-${d.id}`}
                    name={name}
                    meta={
                      <>
                        <span className={styles.badge}>{t('drafts.badge')}</span>
                        {d.updated ? ` · ${t('drafts.updated', { when: format.date(d.updated) })}` : ''}
                      </>
                    }
                    action={
                      <ButtonLink
                        href={d.kind === 'chapter' ? links.editChapter(d.id) : links.editQuiz(d.id)}
                        label={t('linkLabel', { action: t('drafts.edit'), name })}
                      >
                        {t('drafts.edit')}
                      </ButtonLink>
                    }
                  />
                );
              })}
            </ul>
            <div className={styles.row}>
              <a href={links.chapters}>{t('drafts.allChapters')}</a>
              <a href={links.quizzes}>{t('drafts.allQuizzes')}</a>
            </div>
          </>
        )}
      </Block>

      <Block
        title={t('submitted.title')}
        state={submitted}
        isEmpty={(rows) => rows.length === 0}
        empty={<p>{t('submitted.empty')}</p>}
      >
        {(rows) => (
          <ul className={styles.list}>
            {rows.map((row, index) => (
              <SubmittedRow key={row.quizId} {...row} withOverview={index < limits.overviews} />
            ))}
          </ul>
        )}
      </Block>

      <Block
        title={t('attention.title')}
        className={styles.wide}
        state={attention}
        isEmpty={(d) => d.rows.length === 0}
        empty={<p>{t('attention.empty')}</p>}
      >
        {(d) => (
          <>
            <ul className={styles.list}>
              {d.rows.map((row) => {
                const chapter = row.kind === 'chapter';
                const name = chapter
                  ? t('attention.chapterItem', { name: row.name, count: row.count })
                  : t('attention.item', { name: row.name, count: row.count });
                return (
                  <Item
                    key={`${row.kind}-${row.id}`}
                    name={name}
                    meta={chapter ? t('attention.chapterHint') : t('attention.hint')}
                    action={
                      <ButtonLink
                        href={chapter ? links.editChapter(row.id) : links.editQuiz(row.id)}
                        label={t('linkLabel', { action: t('attention.fix'), name: row.name })}
                      >
                        {t('attention.fix')}
                      </ButtonLink>
                    }
                  />
                );
              })}
            </ul>
            <div className={styles.row}>
              <span>{t('attention.total', { count: d.quizzes + d.chapters })}</span>
              {d.quizzes > 0 ? <a href={links.quizIssues}>{t('attention.allQuizzes', { count: d.quizzes })}</a> : null}
              {d.chapters > 0 ? (
                <a href={links.chapterIssues}>{t('attention.allChapters', { count: d.chapters })}</a>
              ) : null}
            </div>
          </>
        )}
      </Block>

      <CoursesBlock query={q.courses} teacher />
    </div>
  );
}

/** "Rychlé akce": new chapter, upload a model, new quiz – in the header of the page (always there, no request). */
export function TeacherActions() {
  const { t } = useTranslation('dashboard');
  return (
    <div role="group" aria-label={t('actions.title')} className={styles.row}>
      <a className={`${actions.button} ${actions.primary}`} href={links.newChapter}>
        {t('actions.chapter')}
      </a>
      <a className={`${actions.button} ${actions.secondary}`} href={links.newModel}>
        {t('actions.model')}
      </a>
      <a className={`${actions.button} ${actions.secondary}`} href={links.newQuiz}>
        {t('actions.quiz')}
      </a>
    </div>
  );
}
