import { useCallback, useMemo, useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import type { Chapter } from '@mish/api-client/chapters';
import { useListModelsByIds } from '@mish/api-client/models';
import { areaExists, buildOutline, type ChapterContent } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { areaCatalog } from './areas';

export interface ChapterModelsInput {
  /** The models the form holds now. */
  mainModelId: string | null;
  subModels: Readonly<Record<string, string>>;
  /** The stored chapter; absent while a new one is written. */
  chapter: Chapter | undefined;
  /** The page with the versions is open: the models of the saved chapter are wanted too. */
  historyOpen: boolean;
}

/** The models of a chapter in the editor: their lookup, their names and their areas, as the form and as stored. */
export function useChapterModels({ mainModelId, subModels, chapter, historyOpen }: ChapterModelsInput) {
  const { t } = useTranslation('chapters');
  const [pickedNames, setPickedNames] = useState<Record<string, string>>({});
  /** The picker's name of a model, shown until the lookup answers. */
  const rememberName = useCallback(
    (model: { id: string; name: string }) => setPickedNames((names) => ({ ...names, [model.id]: model.name })),
    [],
  );

  // The chapter's models in one request (R25): names for the rows, area CSVs for links and the check, the preview.
  const modelIds = useMemo(
    () => [...new Set([...(mainModelId ? [mainModelId] : []), ...Object.values(subModels)])],
    [mainModelId, subModels],
  );
  const models = useListModelsByIds(
    { ids: modelIds },
    { query: { enabled: modelIds.length > 0, placeholderData: keepPreviousData } },
  );
  const loadedModels = useMemo(() => (modelIds.length > 0 ? (models.data ?? []) : []), [modelIds, models.data]);
  const catalog = useMemo(() => areaCatalog(loadedModels), [loadedModels]);
  const areasReady = modelIds.length === 0 || (models.isSuccess && !models.isPlaceholderData);
  const modelName = useCallback(
    (id: string) => loadedModels.find((m) => m.id === id)?.name ?? pickedNames[id],
    [loadedModels, pickedNames],
  );
  // #426: a model is "not available" only once the lookup that asked for it has answered (or failed) without it. Until
  // then (the first load, or a new lookup after the form started again, e.g. after a Moodle import) its name is loading.
  // Placeholder data (the previous ids' answer, kept while a new lookup runs) is not an answer for the new ids.
  // An id the lookup never asks for (the query is off with no ids) cannot wait for it: it is not available.
  const namesSettled = models.isError || (models.isSuccess && !models.isPlaceholderData);
  const nameOf = useCallback(
    (id: string) =>
      modelName(id) ??
      (!namesSettled && modelIds.includes(id) ? t('editor.models.loading') : t('editor.models.unknown')),
    [modelName, namesSettled, modelIds, t],
  );
  const areaName = (modelId: string, textureId: string, areaId: string) =>
    catalog.choices.find((c) => c.modelId === modelId && c.textureId === textureId && c.areaId === areaId)?.areaName ??
    t('editor.mainArea.unknown');

  // #426: the saved subchapter models the form no longer has (the teacher removed them) are not in the lookup above;
  // the restore warning names them, so they get their own lookup while the versions are open. At most 20 (CH-029, the
  // batch's limit); the lookup above stays the form's models only (areas, preview, one request per chapter).
  const savedOnlyIds = useMemo(
    () =>
      historyOpen && chapter
        ? [...new Set([chapter.mainModelId!, ...(chapter.subchapterModels ?? []).map((s) => s.modelId)])]
            .filter((id) => !modelIds.includes(id))
            .slice(0, 20)
        : [],
    [historyOpen, chapter, modelIds],
  );
  const savedOnly = useListModelsByIds({ ids: savedOnlyIds }, { query: { enabled: savedOnlyIds.length > 0 } });
  const savedOnlySettled = savedOnly.isError || savedOnly.isSuccess;
  const savedNameOf = useCallback(
    (id: string) =>
      modelIds.includes(id)
        ? nameOf(id)
        : (savedOnly.data?.find((m) => m.id === id)?.name ??
          pickedNames[id] ??
          (!savedOnlySettled && savedOnlyIds.includes(id) ? t('editor.models.loading') : t('editor.models.unknown'))),
    [modelIds, nameOf, savedOnly.data, pickedNames, savedOnlySettled, savedOnlyIds, t],
  );

  /** PV-13, CH-043: the saved chapter's subchapter models by heading title and model name, for the restore warning. */
  const savedSubchapterModels = useMemo(() => {
    if (!historyOpen || !chapter) return [];
    const titles = new Map(
      buildOutline((chapter.content ?? { blocks: [] }) as ChapterContent).subchapters.map((s) => [s.id, s.title]),
    );
    return (chapter.subchapterModels ?? []).map((s) => ({
      headingBlockId: s.headingBlockId,
      title: titles.get(s.headingBlockId) ?? '',
      model: savedNameOf(s.modelId),
    }));
  }, [historyOpen, chapter, savedNameOf]);

  /** CH-052: the saved chapter's main areas by row and area name, for the restore confirmation. */
  const savedMainAreas = useMemo(() => {
    if (!historyOpen || !chapter) return [];
    const titles = new Map(
      buildOutline((chapter.content ?? { blocks: [] }) as ChapterContent).subchapters.map((s) => [s.id, s.title]),
    );
    const known = [...loadedModels, ...(savedOnly.data ?? [])];
    const { index, choices } = areaCatalog(known);
    return (chapter.mainAreas ?? []).map(({ headingBlockId, textureId, areaId }) => {
      const own = chapter.subchapterModels?.find((s) => s.headingBlockId === headingBlockId)?.modelId;
      const modelId = own ?? chapter.mainModelId!;
      const choice = choices.find((c) => c.modelId === modelId && c.textureId === textureId && c.areaId === areaId);
      return {
        headingBlockId,
        row:
          headingBlockId === null
            ? t('editor.models.intro')
            : titles.get(headingBlockId) || t('editor.models.untitled'),
        area: choice?.areaName ?? t('editor.mainArea.unknown'),
        // Not judged while the model is not read.
        lost: known.some((m) => m.id === modelId) && !areaExists(index, { modelId, textureId, areaId }),
        unchecked: !known.some((m) => m.id === modelId),
      };
    });
  }, [historyOpen, chapter, loadedModels, savedOnly.data, t]);

  return {
    /** The distinct models of the form. */
    modelIds,
    /** Those of them the lookup found. */
    models: loadedModels,
    /** The lookup's error, or null. */
    error: models.isError ? models.error : null,
    catalog,
    /** The areas are those of the form's models: nothing is missing or old. */
    areasReady,
    nameOf,
    areaName,
    rememberName,
    savedSubchapterModels,
    savedMainAreas,
  };
}
