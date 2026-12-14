/**
 * `modelId` and `version` of a model event (docs/events.md "Modely": ModelChanged, ModelPublished, ModelUnpublished,
 * ModelDeleted), or null when the event does not have that shape. The consumers of the projections of problems in
 * `quizzes` and `chapters` (QZ-049, CH-039) read only these two: what changed they read from `models` itself.
 */
export function parseModelEvent(raw: unknown): { modelId: string; version: number } | null {
  const d = (raw ?? {}) as { modelId?: unknown; version?: unknown };
  if (typeof d.modelId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(d.modelId)) return null;
  if (typeof d.version !== 'number' || !Number.isInteger(d.version) || d.version < 1) return null;
  return { modelId: d.modelId, version: d.version };
}
