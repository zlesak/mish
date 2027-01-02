import { Suspense, useEffect, useId, useState, type ReactNode } from 'react';
import { useAuth } from '@mish/auth';
import { useFormat, useTranslation, type TFunction } from '@mish/i18n';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import type { MyAttempt } from '@mish/api-client/assessment';
import type { ReadingChapter } from '@mish/api-client/chapters';
import type { QuickQuiz } from '@mish/api-client/quizzes';
import { ModelPicture } from '@mish/remote-kit/model-picture';
import { PartFailed } from '../errors/PartFailed';
import { StudyBlock, useMyStudy } from '../profile/MyStudy';
import { WithTexts } from '../texts';
import { AttentionBlock, attentionData, useAttentionPlace } from './Attention';
import { Block, BlockGrid, blockState, ButtonLink, Item, useHold } from './Block';
import { CoursesBlock } from './CoursesBlock';
import { limits, useStudentData } from './data';
import styles from './Dashboard.module.css';
import { links } from './links';

/** In progress = not every subchapter read yet; a subchapter added later makes a finished chapter in progress again. */
export const inProgress = (entry: ReadingChapter) => entry.progress.readSubchapterIds.length < entry.subchapterCount;

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);

/**
 * "Pokračovat ve čtení" (from the reading progress, V11-4): the chapter, how far, and a link to the last subchapter.
 * The first chapter is large (`first`), the others are rows.
 */
function ReadingItem({ entry, first }: { entry: ReadingChapter; first: boolean }) {
  const { t } = useTranslation('dashboard');
  const format = useFormat();
  const name = entry.chapter.name ?? '';
  const read = entry.progress.readSubchapterIds.length;
  const percent = entry.subchapterCount === 0 ? 0 : Math.min(100, Math.round((read / entry.subchapterCount) * 100));
  const when = entry.progress.lastVisited;
  const meta = [
    t('reading.progress', { read, count: entry.subchapterCount }),
    when ? t('reading.last', { when: format.dateTime(when) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const action = (
    <ButtonLink
      href={links.chapter(entry.chapter.id ?? '', entry.progress.lastSubchapterId)}
      label={t('linkLabel', { action: t('reading.continue'), name })}
      tone={first ? 'primary' : 'secondary'}
    >
      {t('reading.continue')}
    </ButtonLink>
  );
  const bar = (
    <div
      className={styles.bar}
      role="progressbar"
      aria-label={t('reading.barLabel', { name })}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <span className={styles.fill} style={{ inlineSize: `${percent}%` }} />
    </div>
  );
  if (!first)
    return (
      <Item name={name} meta={meta} action={action}>
        {bar}
      </Item>
    );
  return (
    <li className={styles.first}>
      {entry.chapter.mainModelPictureId && entry.chapter.mainModelId ? (
        <span className={styles.specimen}>
          <ModelPicture modelId={entry.chapter.mainModelId} pictureId={entry.chapter.mainModelPictureId} />
        </span>
      ) : null}
      <span className={styles.firstName}>{name}</span>
      <span className={styles.meta}>{meta}</span>
      {bar}
      <span>{action}</span>
    </li>
  );
}

/** `askedAt`: when the server said how much time is left; counted down here once a minute, not asked again. */
function AttemptItem({ attempt, askedAt }: { attempt: MyAttempt; askedAt: number }) {
  const { t } = useTranslation('dashboard');
  const [now, setNow] = useState(Date.now);
  const remaining = attempt.remainingSeconds ?? null;
  const msLeft = remaining === null ? null : remaining * 1000 - Math.max(0, now - askedAt);
  // Drawn again when the minutes shown change, at zero the last time; a page that slept, as soon as it is shown.
  useEffect(() => {
    if (msLeft === null || msLeft <= 0) return;
    const update = () => setNow(Date.now());
    const timer = setTimeout(update, msLeft % 60_000 || 60_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [now, msLeft]);
  const left =
    msLeft === null
      ? t('todo.noLimit')
      : msLeft > 0
        ? t('todo.remaining', { minutes: Math.ceil(msLeft / 60_000) })
        : t('todo.timeUp');
  return (
    <Item
      keep
      name={
        <>
          {attempt.quizName} <StatusBadge tone="warning" label={t('todo.started')} />
        </>
      }
      meta={`${t('todo.running', { answered: attempt.answeredCount, total: attempt.questionCount })} · ${left}`}
      action={
        <ButtonLink
          href={links.attempt(attempt.quizId)}
          label={t('linkLabel', { action: t('todo.finish'), name: attempt.quizName })}
        >
          {t('todo.finish')}
        </ButtonLink>
      }
    />
  );
}

function QuizItem({ quiz }: { quiz: QuickQuiz }) {
  const { t } = useTranslation('dashboard');
  const format = useFormat();
  const name = quiz.name ?? '';
  const meta = [
    quiz.chapterName ? t('todo.chapter', { name: quiz.chapterName }) : null,
    t('todo.meta', { questions: quiz.questionCount }),
    limitText(t, quiz),
    quiz.dueAt
      ? quiz.pastDue
        ? t('todo.pastDue', { date: format.dateTime(quiz.dueAt) })
        : quiz.closeAfterDue
          ? t('todo.closes', { date: format.dateTime(quiz.dueAt) })
          : t('todo.due', { date: format.dateTime(quiz.dueAt) })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Item
      name={name}
      meta={meta}
      action={
        <ButtonLink href={links.quiz(quiz.id ?? '')} label={t('linkLabel', { action: t('todo.open'), name })}>
          {t('todo.open')}
        </ButtonLink>
      }
    />
  );
}

/** The place of "Moje studium" without its texts: under the overview's own title of it. */
function StudyPlace({ children }: { children: (title: string) => ReactNode }) {
  const { t } = useTranslation('dashboard');
  const id = useId();
  const title = t('study.title');
  return (
    <section className={styles.panel} aria-labelledby={id}>
      <h2 id={id} className={styles.title}>
        {title}
      </h2>
      {children(title)}
    </section>
  );
}

/** Texts that did not arrive are said in the block's place, like a block whose file did not. */
const studyFailed = <StudyPlace>{(title) => <PartFailed name={title} />}</StudyPlace>;

/** While a later visit asks for them again, only this block waits (#818). */
function StudyWaiting() {
  const { t } = useTranslation('dashboard');
  return <StudyPlace>{(title) => <Skeleton label={t('loading', { title })} rows={2} />}</StudyPlace>;
}

/**
 * The student's overview (NAV-005, R55): five calls, four blocks, each with its own state – and a sixth call for "Moje
 * studium" (AN-6) and a seventh for "Moje kurzy" (PV-4).
 *
 * An admin who does not teach (NAV-033) has "Vyžaduje pozornost" over everyone's content (first when it reports,
 * placed like the teacher's), "Pokračovat ve čtení" and "Kvízy k vyplnění" only with something of their own started there (the latter with the running attempts
 * only), no "Poslední výsledky" (that listing holds everyone's), and the news.
 */
export function StudentDashboard() {
  const { t } = useTranslation('dashboard');
  const format = useFormat();
  const { hasRole } = useAuth();
  const learner = !hasRole('admin');
  // Whose an item is is said to staff only (an admin reads this overview too): a student is told no name here.
  const owner = (e: { ownerId?: string | null; ownerName?: string | null }) =>
    learner || e.ownerName === undefined ? null : (e.ownerName ?? (e.ownerId ? t('news.unknownOwner') : null));
  const q = useStudentData(learner);
  const myStudy = useMyStudy(learner);

  const reading = blockState([q.reading], () =>
    (q.reading.data?.elements ?? []).filter(inProgress).slice(0, limits.reading),
  );

  // NAV-010: the page holds the newest `quizzesScan` published quizzes; when the listing has more (`total`), the ones
  // past it are unknown here, so the block never says "nothing left" then – it sends the student to the list.
  const todo = blockState(learner ? [q.attempts, q.quizzes, q.results] : [q.attempts], () => {
    const running = q.attempts.data ?? [];
    // An admin has nothing "to take": only what they have started themselves.
    if (!learner) return { running, open: [], loaded: 0, total: 0, complete: true };
    const taken = new Set([...(q.results.data?.elements ?? []).map((r) => r.quizId), ...running.map((a) => a.quizId)]);
    const loaded = q.quizzes.data?.elements ?? [];
    // QZ-093: one closed by its date cannot be started any more.
    const open = loaded.filter(
      (quiz) => quiz.id !== undefined && !taken.has(quiz.id) && !(quiz.pastDue && quiz.closeAfterDue),
    );
    const total = q.quizzes.data?.total ?? loaded.length;
    return {
      running,
      open: open.slice(0, Math.max(0, limits.shown - running.length)),
      loaded: loaded.length,
      total,
      complete: total <= loaded.length,
    };
  });

  const latest = blockState([q.results], () => (q.results.data?.elements ?? []).slice(0, limits.shown));

  const news = blockState([q.chapters, q.quizzes], () =>
    [
      ...(q.chapters.data?.elements ?? []).map((c) => ({
        kind: 'chapter' as const,
        id: c.id ?? '',
        name: c.name ?? '',
        updated: c.updated,
        owner: owner(c),
      })),
      ...(q.quizzes.data?.elements ?? []).map((z) => ({
        kind: 'quiz' as const,
        id: z.id ?? '',
        name: z.name ?? '',
        updated: z.updated,
        owner: owner(z),
      })),
    ]
      .sort((a, b) => time(b.updated) - time(a.updated))
      .slice(0, limits.shown),
  );

  const attention = blockState([q.issues, q.chapterIssues], () => attentionData(q.issues.data, q.chapterIssues.data));

  // Everything but the news, which come last (NAV-016). An admin has "Vyžaduje pozornost" instead of results, courses
  // and "Moje studium".
  const above = [
    reading,
    todo,
    ...(learner ? [latest, blockState([q.courses], () => null), blockState([myStudy], () => null)] : [attention]),
  ];
  const holding = useHold(above);
  // The admin's "Vyžaduje pozornost" stands as the teacher's does (NAV-016); a student's is never drawn.
  const placed = useAttentionPlace(attention, holding);
  const attentionBlock = learner ? null : <AttentionBlock attention={placed} admin />;

  // An admin's two student blocks: not there while nothing of theirs is started (a failed one is shown, R55). Where they
  // stand is chosen once, when the blocks are shown: one that answers later goes to the end, so nothing moves.
  // A block once shown stays: taking it away during its own "Zkusit znovu" would take the keyboard and the answer.
  const [seen, setSeen] = useState({ reading: false, todo: false });
  const readingShown =
    learner || seen.reading || reading.status === 'error' || (reading.status === 'ready' && reading.data.length > 0);
  const todoShown =
    learner || seen.todo || todo.status === 'error' || (todo.status === 'ready' && todo.data.running.length > 0);
  if (readingShown !== seen.reading || todoShown !== seen.todo) setSeen({ reading: readingShown, todo: todoShown });
  const [places, setPlaces] = useState<{ reading: boolean; todo: boolean } | null>(null);
  if (places === null && !holding) setPlaces({ reading: readingShown, todo: todoShown });
  const readingFirst = places?.reading ?? readingShown;
  const todoFirst = places?.todo ?? todoShown;

  const readingBlock = readingShown ? (
    <Block
      title={t('reading.title')}
      className={`${styles.wide} ${styles.primary}`}
      state={reading}
      isEmpty={(items) => items.length === 0}
      empty={
        <>
          <p>{t('reading.empty')}</p>
          <ButtonLink href={links.chapters}>{t('reading.emptyAction')}</ButtonLink>
        </>
      }
    >
      {(items) => (
        <ul className={styles.list}>
          {items.map((entry, index) => (
            <ReadingItem key={entry.chapter.id} entry={entry} first={index === 0} />
          ))}
        </ul>
      )}
    </Block>
  ) : null;

  const todoBlock = todoShown ? (
    <Block
      title={t('todo.title')}
      state={todo}
      // "Hotovo" only for a complete listing (NAV-010); otherwise the rest is in the list.
      isEmpty={(d) => d.running.length + d.open.length === 0 && d.complete}
      empty={<p>{learner ? t('todo.empty') : t('todo.emptyRunning')}</p>}
    >
      {(d) => (
        <>
          {d.running.length + d.open.length === 0 ? (
            <p>{t('todo.more', { count: d.loaded })}</p>
          ) : (
            <ul className={styles.list}>
              {d.running.map((a) => (
                <AttemptItem key={a.attemptId} attempt={a} askedAt={q.attempts.dataUpdatedAt} />
              ))}
              {d.open.map((quiz) => (
                <QuizItem key={quiz.id} quiz={quiz} />
              ))}
            </ul>
          )}
          {learner ? (
            <a className={styles.more} href={links.quizzes}>
              {t('todo.all', { count: d.total })}
            </a>
          ) : null}
        </>
      )}
    </Block>
  ) : null;

  return (
    <BlockGrid holding={holding} blocks={[...above, news]}>
      {placed.place === 'first' ? attentionBlock : null}
      {readingFirst ? readingBlock : null}
      {learner ? <CoursesBlock query={q.courses} teacher={false} /> : null}
      {todoFirst ? todoBlock : null}
      {placed.place === 'first' ? null : attentionBlock}

      {learner ? (
        <Block
          title={t('results.title')}
          state={latest}
          isEmpty={(items) => items.length === 0}
          empty={<p>{t('results.empty')}</p>}
        >
          {(items) => (
            <>
              <ul className={styles.list}>
                {items.map((r) => {
                  const name = t('results.label', {
                    name: r.name ?? '',
                    percentage: format.percentage(r.percentage, { score: { passPercent: r.passPercent ?? 60 } }),
                  });
                  return (
                    <Item
                      key={r.id}
                      name={name}
                      meta={r.created ? format.date(r.created) : undefined}
                      action={
                        <ButtonLink
                          href={links.result(r.id ?? '')}
                          label={t('linkLabel', { action: t('results.detail'), name })}
                        >
                          {t('results.detail')}
                        </ButtonLink>
                      }
                    />
                  );
                })}
              </ul>
              <a className={styles.more} href={links.myResults}>
                {t('results.all')}
              </a>
            </>
          )}
        </Block>
      ) : null}

      {learner ? (
        <Suspense fallback={<StudyWaiting />}>
          <WithTexts namespaces={['study']} failed={studyFailed}>
            <StudyBlock query={myStudy} />
          </WithTexts>
        </Suspense>
      ) : null}

      <Block
        title={t('news.title')}
        className={`${styles.wide} ${styles.quiet}`}
        state={news}
        isEmpty={(items) => items.length === 0}
        empty={<p>{t('news.empty')}</p>}
      >
        {(items) => (
          <>
            <ul className={styles.list}>
              {items.map((item) => {
                const name =
                  item.kind === 'chapter'
                    ? t('news.chapter', { name: item.name })
                    : t('news.quiz', { name: item.name });
                const action = item.kind === 'chapter' ? t('news.readChapter') : t('news.openQuiz');
                return (
                  <Item
                    key={`${item.kind}-${item.id}`}
                    name={name}
                    meta={[
                      item.owner ? t('news.owner', { name: item.owner }) : null,
                      item.updated ? t('news.updated', { when: format.date(item.updated) }) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    action={
                      <ButtonLink
                        href={item.kind === 'chapter' ? links.chapter(item.id) : links.quiz(item.id)}
                        label={t('linkLabel', { action, name })}
                      >
                        {action}
                      </ButtonLink>
                    }
                  />
                );
              })}
            </ul>
            {/* A phone shows three of them: the lists have all. */}
            <div className={`${styles.row} ${styles.phoneOnly}`}>
              <a href={links.newestChapters}>{t('drafts.allChapters')}</a>
              <a href={links.newestQuizzes}>{t('drafts.allQuizzes')}</a>
            </div>
          </>
        )}
      </Block>

      {readingFirst ? null : readingBlock}
      {todoFirst ? null : todoBlock}
    </BlockGrid>
  );
}

/** The limit of a quiz to write; the reader's own (QZ-095) is said as hers. */
function limitText(t: TFunction<'dashboard'>, { timeLimit, ownTimeLimit }: QuickQuiz): string {
  if (ownTimeLimit === undefined) return timeLimit > 0 ? t('todo.metaTime', { minutes: timeLimit }) : t('todo.noLimit');
  return ownTimeLimit > 0 ? t('todo.metaOwnTime', { minutes: ownTimeLimit }) : t('todo.ownNoLimit');
}
