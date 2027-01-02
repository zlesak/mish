import { useTranslation } from '@mish/i18n';
import type { QuickChapterPage, QuickChapter } from '@mish/api-client/chapters';
import type { QuickQuiz, QuickQuizPage } from '@mish/api-client/quizzes';
import { ButtonLink, Item } from './Block';
import { limits } from './data';
import styles from './Dashboard.module.css';
import { links } from './links';

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);

/** A row of "Vyžaduje pozornost": a quiz with findings or a chapter with broken area links (the stored count). */
const problemOf = (kind: 'chapter' | 'quiz', e: (QuickChapter | QuickQuiz) & { issueCount?: number }) => ({
  kind,
  id: e.id ?? '',
  name: e.name ?? '',
  updated: e.updated,
  count: e.issueCount ?? 0,
  ownerId: e.ownerId,
  ownerName: e.ownerName,
});

/**
 * "Vyžaduje pozornost" (NAV-010): the newest problems of both listings, and their totals from the listings themselves
 * (a page holds five rows; the rest is behind "Zobrazit všechny (N)").
 */
export const attentionData = (quizzes: QuickQuizPage | undefined, chapters: QuickChapterPage | undefined) => ({
  rows: [
    ...(chapters?.elements ?? []).map((c) => problemOf('chapter', c)),
    ...(quizzes?.elements ?? []).map((z) => problemOf('quiz', z)),
  ]
    .sort((a, b) => time(b.updated) - time(a.updated))
    .slice(0, limits.shown),
  quizzes: quizzes?.total ?? 0,
  chapters: chapters?.total ?? 0,
});

/** The rows and the links to the filtered lists. `admin`: the problems are everyone's, so each says whose it is. */
export function AttentionRows({ data, admin }: { data: ReturnType<typeof attentionData>; admin: boolean }) {
  const { t } = useTranslation('dashboard');
  return (
    <>
      <ul className={styles.list}>
        {data.rows.map((row) => {
          const chapter = row.kind === 'chapter';
          const name = chapter
            ? t('attention.chapterItem', { name: row.name, count: row.count })
            : t('attention.item', { name: row.name, count: row.count });
          const owner = row.ownerName ?? (row.ownerId ? t('news.unknownOwner') : null);
          return (
            <Item
              key={`${row.kind}-${row.id}`}
              name={name}
              meta={[
                admin && owner ? t('news.owner', { name: owner }) : null,
                chapter ? t('attention.chapterHint') : t('attention.hint'),
              ]
                .filter(Boolean)
                .join(' · ')}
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
        <span>{t('attention.total', { count: data.quizzes + data.chapters })}</span>
        {data.quizzes > 0 ? <a href={links.quizIssues}>{t('attention.allQuizzes', { count: data.quizzes })}</a> : null}
        {data.chapters > 0 ? (
          <a href={links.chapterIssues}>{t('attention.allChapters', { count: data.chapters })}</a>
        ) : null}
      </div>
    </>
  );
}
