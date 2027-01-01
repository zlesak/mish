import { useQuery } from '@tanstack/react-query';
import { getChapter } from '@mish/api-client/chapters';
import type { ChapterContent } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { useLicenceName } from '@mish/remote-kit/origin-line';
import { Skeleton } from '@mish/ui/skeleton';
import { useProblemText } from '../common/problem';
import { diffBySubchapter, type DiffLine } from './diff';
import styles from './Editor.module.css';

export interface ConflictDiffProps {
  chapterId: string;
  /** The editor's text that could not be saved. */
  mine: ChapterContent;
}

/**
 * PV-13 (#54): "Zobrazit rozdíly" in "Kapitola se mezitím změnila": the text of the version saved meanwhile against
 * the editor's, per subchapter, as lines only in one of them. Its own chunk (loaded on the first press). The saved
 * version is read under a key of its own: writing it into the chapter's query would restart the editor with it and
 * throw the unsaved text away before the teacher decides.
 */
export default function ConflictDiff({ chapterId, mine }: ConflictDiffProps) {
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const licence = useLicenceName();
  const saved = useQuery({
    queryKey: ['chapters', 'conflict-diff', chapterId],
    queryFn: ({ signal }) => getChapter(chapterId, { signal }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const theirs = saved.data?.content as ChapterContent | undefined;
  // CH-069: the origin of a picture is compared as the lines the reader shows.
  const diffs = !theirs
    ? []
    : diffBySubchapter(mine, theirs, ({ author, source, license }) => [
        ...(author ? [t('common:origin.authorOf', { name: author })] : []),
        ...(source ? [`${t('common:origin.source')}: ${source}`] : []),
        ...(license ? [t('common:origin.licenceOf', { name: licence(license) })] : []),
      ]);

  if (saved.isPending) return <Skeleton label={t('editor.conflict.diff.loading')} rows={3} variant="text" />;
  if (saved.isError) return <p role="alert">{t('editor.conflict.diff.error', { reason: problemText(saved.error) })}</p>;
  if (diffs.length === 0) return <p>{t('editor.conflict.diff.none')}</p>;
  return (
    // A scrolling region a keyboard user can reach (it may be longer than the dialog).
    <section className={styles.diff} aria-label={t('editor.conflict.diff.label')} tabIndex={0}>
      <p className={styles.muted}>{t('editor.conflict.diff.legend')}</p>
      {diffs.map((d) => (
        <div key={d.id ?? 'intro'}>
          <h3 className={styles.diffTitle}>{d.title ?? t('editor.conflict.diff.intro')}</h3>
          <ul className={styles.diffLines}>
            {keyed(d.lines.filter((l) => l.kind !== 'same')).map(({ line: l, key }) => (
              <li key={key}>
                {/* The sign is for the eye; a screen reader hears which side the line is on. */}
                {l.kind === 'added' ? (
                  <ins>
                    <span aria-hidden="true">+ </span>
                    <span className={styles.visuallyHidden}>{t('editor.conflict.diff.added')}: </span>
                    {l.text}
                  </ins>
                ) : (
                  <del>
                    <span aria-hidden="true">− </span>
                    <span className={styles.visuallyHidden}>{t('editor.conflict.diff.removed')}: </span>
                    {l.text}
                  </del>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** Stable keys for diff lines: the side and the text, numbered when the same line repeats. */
function keyed(lines: readonly DiffLine[]): { line: DiffLine; key: string }[] {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const base = `${line.kind}:${line.text}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { line, key: `${base}#${n}` };
  });
}
