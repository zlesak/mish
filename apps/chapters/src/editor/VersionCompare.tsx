import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isApiError } from '@mish/api-client';
import { getChapter, useGetChapterVersion, type Chapter, type ChapterVersion } from '@mish/api-client/chapters';
import { useListModelsByIds } from '@mish/api-client/models';
import type { MainArea } from '@mish/content';
import { compareChapters, type CompareSide } from '@mish/content/compare';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { useProblemText } from '../common/problem';
import { areaCatalog } from './areas';
import { VersionDiff, type VersionNames } from './VersionDiff';

/** What of a version, or of the stored chapter, the comparison reads. */
export interface ComparedState extends CompareSide {
  name: string;
  description: string;
  mainModelId: string;
  subchapterModels: Readonly<Record<string, string>>;
  mainAreas: readonly MainArea[];
}

const stateOf = (v: Chapter | ChapterVersion): ComparedState => ({
  name: v.name ?? '',
  description: v.description ?? '',
  content: v.content,
  mainModelId: v.mainModelId ?? '',
  subchapterModels: Object.fromEntries((v.subchapterModels ?? []).map((s) => [s.headingBlockId, s.modelId])),
  mainAreas: v.mainAreas ?? [],
});

const modelsOf = (state: ComparedState | undefined) =>
  state ? [...new Set([state.mainModelId, ...Object.values(state.subchapterModels)])].filter(Boolean) : [];

export interface VersionCompareProps {
  chapterId: string;
  /** The stored chapter the editor holds. */
  chapter: Chapter;
  /** The chapter's current version, as the history says. */
  current: number;
  older: number;
  newer: number;
}

/** One side: the stored chapter, which the history does not hold, or a version of the history. */
function useSide({ chapterId, chapter, current }: VersionCompareProps, version: number) {
  const isCurrent = version === current;
  // Saved by somebody else meanwhile: read under a key of its own, the editor's copy is not touched.
  const held = isCurrent && chapter.version === current ? chapter : undefined;
  const stored = useQuery({
    queryKey: ['chapters', 'versions-current', chapterId, version],
    queryFn: ({ signal }) => getChapter(chapterId, { signal }),
    enabled: isCurrent && !held,
  });
  const earlier = useGetChapterVersion(chapterId, version, { query: { enabled: !isCurrent } });
  const query = isCurrent ? stored : earlier;
  const data = held ?? query.data;
  const state = useMemo(() => (data ? stateOf(data) : undefined), [data]);
  const offline = !data && query.fetchStatus === 'paused';
  return { state, offline, error: held ? null : query.error, retry: () => void query.refetch(), version };
}

/** CH-082: reads both sides and shows how they differ. */
export function VersionCompare(props: VersionCompareProps) {
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const older = useSide(props, props.older);
  const newer = useSide(props, props.newer);
  const olderIds = modelsOf(older.state);
  const newerIds = modelsOf(newer.state);
  // One request a side: a chapter holds at most as many models as one lookup takes (CH-029).
  const olderModels = useListModelsByIds({ ids: olderIds }, { query: { enabled: olderIds.length > 0 } });
  const newerModels = useListModelsByIds({ ids: newerIds }, { query: { enabled: newerIds.length > 0 } });
  const unreadModels = [olderModels, newerModels].filter((q) => q.isError || q.fetchStatus === 'paused');
  const unread = unreadModels.length > 0;
  const names = useMemo<VersionNames>(() => {
    const models = [...(newerModels.data ?? []), ...(olderModels.data ?? [])];
    const { choices } = areaCatalog(models);
    const loading = olderModels.isLoading || newerModels.isLoading;
    // Not read is not the same as not there.
    const missing = unread
      ? t('editor.history.modelUnread')
      : loading
        ? t('editor.models.loading')
        : t('editor.models.unknown');
    return {
      model: (id) => models.find((m) => m.id === id)?.name ?? missing,
      area: (modelId, textureId, areaId) =>
        choices.find((c) => c.modelId === modelId && c.textureId === textureId && c.areaId === areaId)?.areaName ??
        t('editor.mainArea.unknown'),
    };
  }, [olderModels.data, olderModels.isLoading, newerModels.data, newerModels.isLoading, unread, t]);
  const diff = useMemo(
    () => (older.state && newer.state ? compareChapters(older.state, newer.state) : null),
    [older.state, newer.state],
  );

  const failed = older.error ? older : newer.error ? newer : null;
  if (failed?.error) {
    if (isApiError(failed.error) && failed.error.status === 404)
      return <Notification tone="danger" title={t('editor.history.gone', { version: failed.version })} />;
    return (
      <Notification
        tone="danger"
        title={t('editor.history.compareError', { reason: problemText(failed.error) })}
        action={
          <Button variant="secondary" onPress={failed.retry}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  }
  if (!diff && (older.offline || newer.offline))
    return <Notification tone="warning" title={t('editor.history.offline')} />;
  if (!diff) return <Skeleton label={t('editor.history.compareLoading')} rows={6} variant="text" />;
  return (
    <>
      {unread ? (
        <Notification
          tone="warning"
          title={t('editor.history.modelsFailed')}
          action={
            <Button variant="secondary" onPress={() => unreadModels.forEach((q) => void q.refetch())}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : null}
      <VersionDiff
        key={`${older.version}-${newer.version}`}
        diff={diff}
        older={older.state!}
        newer={newer.state!}
        names={names}
      />
    </>
  );
}
