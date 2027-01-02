import { useId, useRef } from 'react';
import { useSearchParams, useLocation } from 'react-router';
import { useListChapterVersions, type Chapter, type ChapterVersionSummary } from '@mish/api-client/chapters';
import { useFormat, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Select } from '@mish/ui/select';
import { Skeleton } from '@mish/ui/skeleton';
import { useProblemText } from '../common/problem';
import styles from './Editor.module.css';
import { VersionCompare } from './VersionCompare';
import { VersionList } from './VersionList';
import { VersionRestore, type VersionRestoreProps } from './VersionRestore';
import { useVersionText } from './versionText';

// One chunk with the conflict's differences (the page and the conflict dialog load both from here: one remoteEntry hash
// entry, not two).
export { default as ConflictDiff } from './ConflictDiff';

/** CH-042, CH-080: the history holds at most 20 versions and 10 named ones, so one page shows all of them. */
const PAGE_SIZE = 30;

export type VersionsPageProps = Omit<
  VersionRestoreProps,
  'versionNumber' | 'currentVersion' | 'state' | 'chapterName' | 'chapterId'
> & {
  chapterId: string;
  /** The stored chapter. */
  chapter: Chapter;
};

/**
 * CH-081: the versions of a chapter on a page of their own: the list on top, the comparison of two of them below it.
 * Only the owner, an admin and a co-author reach the editor it stands in (the API decides anyway, CH-044).
 */
export function VersionsPage(props: VersionsPageProps) {
  const { chapterId } = props;
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const versions = useListChapterVersions(chapterId, { page: 0, size: PAGE_SIZE }, { query: { staleTime: 0 } });
  if (versions.isPending)
    return versions.fetchStatus === 'paused' ? (
      <Notification tone="warning" title={t('editor.history.offline')} />
    ) : (
      <Skeleton label={t('editor.history.loading')} rows={4} />
    );
  if (versions.isError)
    return (
      <Notification
        tone="danger"
        title={t('editor.history.error', { reason: problemText(versions.error) })}
        action={
          <Button variant="secondary" onPress={() => void versions.refetch()}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  return <Versions {...props} current={versions.data.current} earlier={versions.data.elements} />;
}

function Versions({
  current,
  earlier,
  ...props
}: VersionsPageProps & { current: ChapterVersionSummary; earlier: readonly ChapterVersionSummary[] }) {
  const { chapterId, chapter, dirty } = props;
  const { t } = useTranslation('chapters');
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const listId = useId();
  const compareId = useId();
  const compareRef = useRef<HTMLHeadingElement>(null);

  /** CH-081: the address holds the choice; without one it is the previous save against the current state. */
  const numberOf = (value: string | null, fallback: number) => {
    if (value === 'current') return current.version;
    // Anything that is no version number is no choice.
    return value !== null && /^[1-9]\d{0,14}$/.test(value) ? Number(value) : fallback;
  };
  const older = numberOf(params.get('from'), earlier[0]?.version ?? current.version);
  const newer = numberOf(params.get('to'), current.version);
  // Replaced, not added: Back leaves the page, as before a choice.
  const choose = (from: number, to: number) =>
    void setParams(
      { from: String(from), to: to === current.version ? 'current' : String(to) },
      { replace: true, state },
    );

  const known = (version: number) => version === current.version || earlier.some((v) => v.version === version);
  const gone = [older, newer].find((version) => !known(version));

  return (
    <div className={styles.versions}>
      {dirty ? <Notification tone="info" title={t('editor.history.unsaved')} /> : null}
      <section className={styles.sections} aria-labelledby={listId}>
        <h2 id={listId} className={styles.panelTitle}>
          {t('editor.history.listTitle')}
        </h2>
        <p className={styles.muted}>{t('editor.history.note')}</p>
        <VersionList
          chapterId={chapterId}
          current={current}
          earlier={earlier}
          // With one version nothing is compared.
          older={earlier.length ? older : undefined}
          newer={earlier.length ? newer : undefined}
          onCompare={(version) => {
            choose(version, current.version);
            // The comparison stands below the fold: the reader is taken to it.
            compareRef.current?.focus();
          }}
        />
      </section>
      {earlier.length === 0 ? (
        <p>{t('editor.history.empty')}</p>
      ) : (
        <section className={styles.sections} aria-labelledby={compareId}>
          <h2 id={compareId} ref={compareRef} tabIndex={-1} className={styles.panelTitle}>
            {t('editor.history.compareTitle')}
          </h2>
          <div className={styles.pair}>
            <VersionSelect
              label={t('editor.history.older')}
              versions={earlier}
              current={current.version}
              value={older}
              onChange={(version) => choose(version, newer)}
            />
            <VersionSelect
              label={t('editor.history.newer')}
              versions={[current, ...earlier]}
              current={current.version}
              value={newer}
              onChange={(version) => choose(older, version)}
            />
          </div>
          {gone !== undefined ? (
            <Notification tone="danger" title={t('editor.history.gone', { version: gone })} />
          ) : (
            <>
              {older === current.version ? null : (
                <VersionRestore
                  key={older}
                  chapterId={chapterId}
                  versionNumber={older}
                  currentVersion={chapter.version ?? 1}
                  state={chapter.state}
                  chapterName={chapter.name ?? ''}
                  dirty={dirty}
                  lostRef={props.lostRef}
                  onRestored={props.onRestored}
                  onConflict={props.onConflict}
                  {...(props.onPending ? { onPending: props.onPending } : null)}
                  subchapterModels={props.subchapterModels}
                  mainAreas={props.mainAreas}
                />
              )}
              {older < newer ? (
                <VersionCompare
                  chapterId={chapterId}
                  chapter={chapter}
                  current={current.version}
                  older={older}
                  newer={newer}
                />
              ) : (
                <Notification tone="warning" title={t('editor.history.sameChoice')} />
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

function VersionSelect({
  label,
  versions,
  current,
  value,
  onChange,
}: {
  label: string;
  versions: readonly ChapterVersionSummary[];
  current: number;
  value: number;
  onChange: (version: number) => void;
}) {
  const { t } = useTranslation('chapters');
  const format = useFormat();
  const text = useVersionText(current);
  const options = versions.map((v) => ({
    id: v.version,
    label: t('editor.history.option', {
      // Two versions may bear one name: a named one says its number too.
      name: v.label === null ? text.name(v) : t('editor.history.numbered', { name: text.name(v), version: v.version }),
      when: format.dateTime(new Date(v.savedAt)),
      who: text.who(v),
    }),
  }));
  return (
    <Select
      label={label}
      placeholder={label}
      options={options}
      value={options.some((o) => o.id === value) ? value : null}
      onChange={(key) => onChange(Number(key))}
    />
  );
}
