import type { ClientSession, Db } from 'mongodb';

/**
 * The own write's side of the issue projections' guard (QZ-049, CH-039, PV-8; DEVCR-PV-8 MAJOR-1). A write that counts
 * an entity's problems reads the models' areas; a model event's consumer recomputes every entity it finds over the
 * model. A write that **adds** an entity to a model (create, or an update that now uses the model) is invisible to a
 * consumer running at the same time, so the two would touch no common document and both commit – the consumer
 * without the new entity, the write with the areas from before the change – and the stored count would stay wrong.
 *
 * So the write first writes the guard document of every model it uses (the one the consumer writes its applied
 * `version` to), **before** it reads the areas: the two transactions then always conflict on it and one retries –
 * either the consumer, which then sees the entity, or the write, which then reads the new areas. The guard gets no
 * `version` here (an upserted one without it still lets the next event apply).
 */
export async function touchIssueGuards(
  db: Db,
  collection: string,
  modelIds: readonly string[],
  session: ClientSession,
): Promise<void> {
  // Sorted: two writes over the same models touch them in the same order.
  for (const modelId of [...new Set(modelIds)].sort())
    await db
      .collection<{ _id: string }>(collection)
      .updateOne({ _id: modelId }, { $inc: { writes: 1 } }, { session, upsert: true });
}
