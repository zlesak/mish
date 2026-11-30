// The models the texture questions refer to, read in the detail shape (textures with their area CSVs, R38): the names
// for the form, the areas to choose from, and the facts the check needs (published, areas per texture, R43).
import { useQueries } from '@tanstack/react-query';
import { isApiError } from '@mish/api-client';
import { getGetModelQueryOptions, type Model } from '@mish/api-client/models';
import { parseAreasCsv } from '@mish/model-files';
import type { ModelCheckRef } from '@mish/quiz-core';
import type { ModelStatus } from './check';

export interface LoadedModel {
  /** `unknown`: the read failed for another reason than "not there" (a 5xx, the network); not judged by the check. */
  status: 'loading' | 'unknown' | 'missing' | 'ready';
  model?: Model;
  refetch?: () => void;
}

export interface TextureAreas {
  textureId: string;
  name: string;
  areas: { color: string; name: string }[];
}

/** Textures of a model that carry areas (FILE-011: the other textures with a CSV), in the model's order. */
export function textureAreas(model: Model): TextureAreas[] {
  return (model.otherTextures ?? []).flatMap((texture) => {
    if (!texture.id || !texture.csvContent) return [];
    const seen = new Set<string>();
    const areas = parseAreasCsv(texture.csvContent).areas.filter((a) => !seen.has(a.color) && !!seen.add(a.color));
    return areas.length > 0 ? [{ textureId: texture.id, name: texture.name ?? texture.id, areas }] : [];
  });
}

/** What `checkQuizRefs` needs of a model (texture id → area colours, `ModelAreas` of the server). */
export function modelRef(model: Model): ModelCheckRef {
  return {
    published: model.state === 'published',
    areas: Object.fromEntries(textureAreas(model).map((t) => [t.textureId, t.areas.map((a) => a.color)])),
  };
}

const gone = (error: unknown) => isApiError(error) && [400, 403, 404, 410].includes(error.status);

export function useModels(ids: readonly string[]): ReadonlyMap<string, LoadedModel> {
  const results = useQueries({
    queries: ids.map((id) =>
      getGetModelQueryOptions(id, { query: { retry: (count, error) => !gone(error) && count < 2 } }),
    ),
  });
  const map = new Map<string, LoadedModel>();
  ids.forEach((id, i) => {
    const q = results[i];
    if (!q) return;
    const refetch = () => void q.refetch();
    if (q.data) map.set(id, { status: 'ready', model: q.data, refetch });
    else if (q.isError) map.set(id, { status: gone(q.error) ? 'missing' : 'unknown', refetch });
    else map.set(id, { status: 'loading', refetch });
  });
  return map;
}

/** The slice of `useModels` the check reads. */
export function modelStatuses(models: ReadonlyMap<string, LoadedModel>): Map<string, ModelStatus> {
  const out = new Map<string, ModelStatus>();
  for (const [id, m] of models) {
    if (m.status === 'ready' && m.model) out.set(id, { status: 'ready', ref: modelRef(m.model) });
    else out.set(id, { status: m.status === 'ready' ? 'unknown' : m.status });
  }
  return out;
}
