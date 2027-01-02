import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError } from '@mish/api-client';
import {
  getListChapterVersionsQueryKey,
  setChapterVersionLabel,
  type ChapterVersionSummary,
} from '@mish/api-client/chapters';
import { useFormat, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazyDialog } from '@mish/ui/notification';
import { StatusBadge } from '@mish/ui/status-badge';
import { TextField } from '@mish/ui/text-field';
import { useProblemText } from '../common/problem';
import styles from './Editor.module.css';
import { useVersionText } from './versionText';

/** The list opens with the newest ones and the named ones; the rest are a press away. */
const NEWEST = 5;
/** CH-042: how long a version without a name stays, and how many of them. */
const KEPT_DAYS = 180;
const KEPT_SAVES = 20;

export interface VersionListProps {
  chapterId: string;
  current: ChapterVersionSummary;
  /** Newest first, without the current state. */
  earlier: readonly ChapterVersionSummary[];
  /** The versions chosen for the comparison; none while there is nothing to compare. */
  older: number | undefined;
  newer: number | undefined;
  onCompare: (version: number) => void;
}

export function VersionList({ chapterId, current, earlier, older, newer, onCompare }: VersionListProps) {
  const { t } = useTranslation('chapters');
  const format = useFormat();
  const text = useVersionText(current.version);
  const [all, setAll] = useState(false);
  const [naming, setNaming] = useState<number>();
  const versions = [current, ...earlier];
  const shown = all ? versions : versions.filter((v, i) => i < NEWEST || v.label !== null);
  const named = versions.find((v) => v.version === naming);
  return (
    <>
      <ul className={styles.versionList} aria-label={t('editor.history.list')}>
        {shown.map((v) => {
          const isCurrent = v.version === current.version;
          const values = { version: v.version };
          const chosen =
            v.version === older
              ? t('editor.history.chosenOlder')
              : v.version === newer
                ? t('editor.history.chosenNewer')
                : null;
          return (
            <li key={v.version} className={styles.versionItem}>
              <span className={styles.versionMain}>
                <b>{text.name(v)}</b> {chosen ? <StatusBadge tone="info" label={chosen} /> : null}{' '}
                {v.label !== null ? <StatusBadge tone="neutral" label={t('editor.history.kept')} /> : null}
                <span className={styles.versionMeta}>
                  {t('editor.history.item', {
                    version: v.version,
                    when: format.dateTime(new Date(v.savedAt)),
                    who: text.who(v),
                  })}
                </span>
                {v.changes ? <span className={styles.versionMeta}>{text.changes(v.changes)}</span> : null}
              </span>
              <span className={styles.versionActions}>
                {isCurrent ? null : (
                  <Button
                    variant="quiet"
                    aria-label={t('editor.history.withCurrentOf', values)}
                    onPress={() => onCompare(v.version)}
                  >
                    {t('editor.history.withCurrent')}
                  </Button>
                )}
                <Button
                  variant="quiet"
                  aria-label={
                    v.label === null ? t('editor.history.nameOf', values) : t('editor.history.renameOf', values)
                  }
                  onPress={() => setNaming(v.version)}
                >
                  {v.label === null ? t('editor.history.name') : t('editor.history.rename')}
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
      {versions.length > shown.length || all ? (
        <div>
          <Button variant="quiet" aria-expanded={all} onPress={() => setAll(!all)}>
            {all
              ? t('editor.history.showFewer')
              : t('editor.history.showAll', { count: versions.length - shown.length })}
          </Button>
        </div>
      ) : null}
      {named ? (
        <NameDialog
          key={named.version}
          chapterId={chapterId}
          version={named}
          isCurrent={named.version === current.version}
          // With the current state, which becomes a version at the next save (CH-042).
          newerUnnamed={versions.filter((v) => v.version > named.version && v.label === null).length}
          // The save that made the next newer state is the one that replaced this one.
          replacedAt={versions[versions.indexOf(named) - 1]?.savedAt ?? named.savedAt}
          onClose={() => setNaming(undefined)}
        />
      ) : null}
    </>
  );
}

function NameDialog({
  chapterId,
  version,
  isCurrent,
  newerUnnamed,
  replacedAt,
  onClose,
}: {
  chapterId: string;
  version: ChapterVersionSummary;
  isCurrent: boolean;
  newerUnnamed: number;
  replacedAt: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const [value, setValue] = useState(version.label ?? '');
  /** When the clearing was asked for; null = not asked. */
  const [asked, setAsked] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const values = { version: version.version };

  async function save(label: string | null) {
    setFailure(null);
    if (!navigator.onLine) return setFailure(t('editor.history.offline'));
    setSaving(true);
    try {
      await setChapterVersionLabel(chapterId, version.version, { label });
      await queryClient.invalidateQueries({ queryKey: getListChapterVersionsQueryKey(chapterId) });
      onClose();
    } catch (error) {
      setSaving(false);
      const limit = isApiError(error) ? error.errors?.find((e) => e.code === 'VERSION_LABEL_LIMIT_REACHED') : undefined;
      setFailure(
        limit
          ? t('editor.history.errors.VERSION_LABEL_LIMIT_REACHED', { max: limit.params?.['maxNamedVersions'] })
          : t('editor.history.nameFailed', { reason: problemText(error) }),
      );
      // The history may differ by now: a version gone, or the name stored although no answer came.
      void queryClient.invalidateQueries({ queryKey: getListChapterVersionsQueryKey(chapterId) });
    }
  }

  // CH-042, CH-080: without a name the limits hold again.
  const consequence = () => {
    if (isCurrent) return t('editor.history.clearCurrent');
    if (asked! - Date.parse(replacedAt) > KEPT_DAYS * 86_400_000) return t('editor.history.clearOld');
    return newerUnnamed >= KEPT_SAVES ? t('editor.history.clearBeyond') : t('editor.history.clearKept');
  };

  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => !open && onClose()}
      title={asked === null ? t('editor.history.nameTitle', values) : t('editor.history.clearTitle', values)}
      closeLabel={t('editor.history.nameCancel')}
    >
      <form
        className={styles.sections}
        onSubmit={(event) => {
          event.preventDefault();
          if (!value.trim()) return;
          // What the server cleans away leaves no name (CH-080): said at the field.
          if (!value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]/gu, '')) return setInvalid(true);
          void save(value.trim());
        }}
      >
        {failure ? (
          <p role="alert" className={styles.refusal}>
            {failure}
          </p>
        ) : null}
        {asked === null ? (
          <>
            <TextField
              label={t('editor.history.nameField')}
              description={t('editor.history.nameHint')}
              value={value}
              onChange={(next) => (setValue(next), setInvalid(false))}
              isInvalid={invalid}
              {...(invalid ? { errorMessage: t('editor.history.nameInvisible') } : null)}
              maxLength={80}
              autoFocus
            />
            <div className={styles.actionButtons}>
              {version.label === null ? null : (
                <Button variant="quiet" isDisabled={saving} onPress={() => setAsked(Date.now())}>
                  {t('editor.history.clear')}
                </Button>
              )}
              <Button variant="secondary" onPress={onClose}>
                {t('editor.history.nameCancel')}
              </Button>
              <Button
                type="submit"
                isDisabled={!value.trim()}
                isPending={saving}
                pendingLabel={t('editor.actions.saving')}
              >
                {t('editor.history.nameSave')}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>{consequence()}</p>
            <div className={styles.actionButtons}>
              <Button variant="secondary" autoFocus onPress={() => setAsked(null)}>
                {t('editor.history.clearKeep')}
              </Button>
              <Button isPending={saving} pendingLabel={t('editor.actions.saving')} onPress={() => void save(null)}>
                {t('editor.history.clear')}
              </Button>
            </div>
          </>
        )}
      </form>
    </LazyDialog>
  );
}
