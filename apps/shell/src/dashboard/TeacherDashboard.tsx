import { useAuth } from '@mish/auth';
import { useFormat, useTranslation } from '@mish/i18n';
import type { QuickChapter } from '@mish/api-client/chapters';
import type { QuickQuiz } from '@mish/api-client/quizzes';
import { AttentionBlock, attentionData, useAttentionPlace } from './Attention';
import { Block, BlockGrid, blockState, ButtonLink, Item, useHold } from './Block';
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
  // The overview has a row per wording (ASM-080): only those the quiz asks now are judged, by their number in it.
  const worst = data?.questions.reduce<{ number: number; share: number } | null>(
    (acc, question) =>
      !question.earlierWording && (acc === null || question.correctShare < acc.share)
        ? { number: question.number, share: question.correctShare }
        : acc,
    null,
  );
  // The numbers have their place while they are on the way, so the row keeps its height when they arrive.
  const pending = withOverview && overview.isPending;
  const labels = {
    count: t('submitted.stats.count'),
    average: t('submitted.stats.average'),
    worst: t('submitted.stats.worst'),
  };
  // Numbers that failed leave their room too: the date stands where they would be.
  // A later refetch that fails keeps the loaded numbers (`isError` with data): only a row without any is failed.
  const failed = !data && overview.isError;
  const stats = data
    ? [
        { label: labels.count, value: String(data.attemptCount) },
        data.averagePercentage === null
          ? null
          : { label: labels.average, value: format.percentage(data.averagePercentage, { score: {} }) },
        worst
          ? {
              label: labels.worst,
              value: t('submitted.stats.worstValue', {
                number: worst.number,
                percentage: format.percentage(worst.share * 100, { maximumFractionDigits: 0 }),
              }),
            }
          : null,
      ].filter((stat) => stat !== null)
    : pending || failed
      ? // Unseen stand-ins about as wide as the values, so that a phone's line breaks do not change either.
        [
          { label: labels.count, value: '00' },
          { label: labels.average, value: format.percentage(50) },
          {
            label: labels.worst,
            value: t('submitted.stats.worstValue', { number: 1, percentage: format.percentage(50) }),
          },
        ]
      : null;
  const numbers = stats ? (
    <dl className={data ? styles.stats : `${styles.stats} ${styles.unseen}`} aria-hidden={data ? undefined : true}>
      {stats.map((stat) => (
        <div key={stat.label} className={styles.stat}>
          <dt>{stat.label}</dt>
          <dd>{stat.value}</dd>
        </div>
      ))}
    </dl>
  ) : null;
  const last = latest ? t('submitted.last', { when: format.dateTime(latest) }) : null;
  return (
    <Item
      name={name}
      // The numbers stand before the action, as a phone shows them.
      meta={
        failed ? (
          <div className={styles.stacked}>
            {numbers}
            <span>{last}</span>
          </div>
        ) : (
          (numbers ?? last)
        )
      }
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

/**
 * The teacher's overview (NAV-005, QZ-047, CH-039, NAV-010, R55): at most 8 calls, four blocks ("Moje kurzy", PV-4, the
 * last), each with its own state.
 */
export function TeacherDashboard() {
  const { t } = useTranslation('dashboard');
  const format = useFormat();
  // The server gives an administrator everyone's problems (CH-039, QZ-047).
  const admin = useAuth().hasRole('admin');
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

  const attention = blockState([q.issues, q.chapterIssues], () => attentionData(q.issues.data, q.chapterIssues.data));

  // Everything but "Moje kurzy", which come last (NAV-016).
  const above = [drafts, submitted, attention];
  const holding = useHold(above);
  const placed = useAttentionPlace(attention, holding);
  const attentionBlock = <AttentionBlock attention={placed} admin={admin} />;

  return (
    <BlockGrid holding={holding} blocks={[...above, blockState([q.courses], () => null)]}>
      {placed.place === 'first' ? attentionBlock : null}
      <Block
        title={t('drafts.title')}
        state={drafts}
        isEmpty={(items) => items.length === 0}
        // #855: what a new teacher does first, in the order content is built (#457).
        empty={
          <>
            <p>{t('drafts.empty')}</p>
            <div className={styles.row}>
              <ButtonLink href={links.newModel}>{t('drafts.newModel')}</ButtonLink>
              <ButtonLink href={links.newChapter}>{t('drafts.newChapter')}</ButtonLink>
              <ButtonLink href={links.newQuiz}>{t('drafts.newQuiz')}</ButtonLink>
            </div>
          </>
        }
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
              <a href={links.myChapterDrafts}>{t('drafts.allChapters')}</a>
              <a href={links.myQuizDrafts}>{t('drafts.allQuizzes')}</a>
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
          <>
            <ul className={styles.list}>
              {rows.map((row, index) => (
                <SubmittedRow key={row.quizId} {...row} withOverview={index < limits.overviews} />
              ))}
            </ul>
            {/* A phone shows three of them. */}
            <div className={`${styles.row} ${styles.phoneOnly}`}>
              <a href={links.myResults}>{t('results.all')}</a>
            </div>
          </>
        )}
      </Block>

      {placed.place === 'first' ? null : attentionBlock}

      <CoursesBlock query={q.courses} teacher />
    </BlockGrid>
  );
}
