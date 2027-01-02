import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import type { QuickChapterPage, QuickChapter } from '@mish/api-client/chapters';
import type { QuickQuiz, QuickQuizPage } from '@mish/api-client/quizzes';
import { Block, ButtonLink, Item, type BlockState } from './Block';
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
function AttentionRows({ data, admin }: { data: ReturnType<typeof attentionData>; admin: boolean }) {
  const { t } = useTranslation('dashboard');
  // A teacher's lists may remember "mine": an administrator's link says everybody's, so that N matches.
  const scope = admin ? '&scope=all' : '';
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
        {data.quizzes > 0 ? (
          <a href={`${links.quizIssues}${scope}`}>{t('attention.allQuizzes', { count: data.quizzes })}</a>
        ) : null}
        {data.chapters > 0 ? (
          <a href={`${links.chapterIssues}${scope}`}>{t('attention.allChapters', { count: data.chapters })}</a>
        ) : null}
      </div>
    </>
  );
}

/**
 * Where "Vyžaduje pozornost" stands (NAV-016): first when it reports something, otherwise after the drafts and the
 * submitted quizzes. Its place is chosen once, when the blocks are shown: if it has not answered by then, it keeps the
 * later place, so nothing moves under the reader. It moves only when the reader's own retry brings something to report,
 * and the keyboard moves with it.
 */
export function useAttentionPlace<T extends { rows: readonly unknown[] }>(state: BlockState<T>, holding: boolean) {
  const reports = state.status === 'ready' && state.data.rows.length > 0;
  const [place, setPlace] = useState<'first' | 'later' | null>(null);
  /** The reader asked again and the answer is not shown yet (or it moved the block). */
  const [retried, setRetried] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  if (place === null && !holding) setPlace(reports ? 'first' : 'later');
  else if (place === 'later' && retried && reports) setPlace('first');
  // The retry's answer is shown and brings nothing to report: what a later refetch finds moves nothing.
  else if (retried && state.status === 'ready' && !reports) setRetried(false);

  // The block is a new element in its new place: the keyboard and the view follow the reader's retry there (#441),
  // unless the reader has moved on. <main> holds the focus after a click on nothing, which is nowhere too.
  useLayoutEffect(() => {
    if (place !== 'first' || !retried) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.id !== MAIN_CONTENT_ID) return;
    headingRef.current?.focus();
    headingRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [place, retried]);

  const shown: BlockState<T> =
    state.status !== 'error'
      ? state
      : {
          status: 'error',
          retry: async () => {
            setRetried(true);
            const outcome = await state.retry();
            if (outcome.isError) setRetried(false);
            return outcome;
          },
        };
  return { place, state: shown, headingRef };
}

/** The block in the place `useAttentionPlace` gave it: something to report stands out, all in order is one line. */
export function AttentionBlock<T extends ReturnType<typeof attentionData>>({
  attention,
  admin,
}: {
  attention: ReturnType<typeof useAttentionPlace<T>>;
  admin: boolean;
}) {
  const { t } = useTranslation('dashboard');
  const { state, place, headingRef } = attention;
  const reports = state.status === 'ready' && state.data.rows.length > 0;
  // First only by a cached answer on return, with nothing to report any more: it keeps the panel of its place.
  const oneLine = state.status === 'ready' && !reports && place !== 'first';
  return (
    <Block
      title={t('attention.title')}
      className={[styles.wide, reports ? styles.warn : '', oneLine ? styles.line : ''].filter(Boolean).join(' ')}
      state={state}
      headingRef={headingRef}
      isEmpty={(d) => d.rows.length === 0}
      empty={<p>{admin ? t('attention.emptyAll') : t('attention.empty')}</p>}
    >
      {(d) => <AttentionRows data={d} admin={admin} />}
    </Block>
  );
}
