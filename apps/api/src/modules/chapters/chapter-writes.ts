import type { ClientSession, Collection } from 'mongodb';
import {
  err,
  ok,
  TransactionAbort,
  type AppError,
  type AuditLog,
  type DomainEventPublisher,
  type EventInput,
  type Result,
} from '@mish/service-kit';
import type { EventData, EventType } from '../../shared/events';
import type { ModelsPublicApi } from '../models';
import type { AccessCheck, ChapterAccessFields } from './access';
import type { ChapterDocument } from './chapter';

// What the writes of a chapter share (ChaptersService, ChapterPublishing, ChapterAccessGrants, ChapterCollaborators).

export const EVENT_VERSION = 1;

/** All models published; otherwise 422 MODEL_NOT_PUBLISHED with `{ id, name }` (name null = model gone). */
export async function requirePublished(
  models: ModelsPublicApi,
  modelIds: readonly string[],
  knownMissing: readonly string[] = [],
): Promise<Result<void, AppError>> {
  const published = new Set((await models.getPublishedModels(modelIds)).map((m) => m.id));
  const notPublished = modelIds.filter((id) => !published.has(id) || knownMissing.includes(id));
  if (notPublished.length === 0) return ok(undefined);
  const names = await models.getModelNames(notPublished);
  return err({
    code: 'MODEL_NOT_PUBLISHED',
    params: { models: notPublished.map((id) => ({ id, name: names.get(id) ?? null })) },
  });
}

/** The chapter as the write's transaction reads it, the permission decided on it; a refusal aborts. */
export async function requireAllowed(
  collection: Collection<ChapterDocument>,
  id: string,
  check: AccessCheck,
  session: ClientSession,
): Promise<ChapterAccessFields> {
  const before = await collection.findOne<ChapterAccessFields>({ _id: id }, { session, projection: { content: 0 } });
  if (before === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
  const refused = check(before);
  if (refused !== null) throw new TransactionAbort(refused);
  return before;
}

export function emit<K extends EventType>(
  events: DomainEventPublisher,
  session: ClientSession,
  type: K,
  doc: ChapterDocument,
  data: NoInfer<EventData<K>>,
): Promise<unknown> {
  return events.publish(session, {
    type,
    version: EVENT_VERSION,
    aggregate: { type: 'chapter', id: doc._id },
    data,
  } as EventInput); // the parameters pair the type with its data
}

/**
 * AUD-001: successful writes with entity type, id and name (never content, AUD-003); `permissions`: the matrix actions
 * that allowed it, where the write decides them itself (a content save: a co-author's `chapter.edit-collaborator`).
 */
export function audited(
  audit: AuditLog,
  action: string,
  doc: ChapterDocument,
  userId?: string,
  permissions?: readonly string[],
): void {
  audit.record({
    action,
    outcome: 'success',
    entity: { type: 'chapter', id: doc._id, name: doc.name },
    ...(userId === undefined ? {} : { userId }),
    ...(permissions === undefined ? {} : { permissions }),
  });
}

/** docs/events.md: ids, names, state and version only, never content (T-B3-06). */
export const changeData = (doc: ChapterDocument) => ({
  chapterId: doc._id,
  name: doc.name,
  state: doc.state,
  version: doc.version,
});
/** ChapterUpdated also names the owner (PV-3, docs/events.md: a new field, backward compatible). */
export const updatedData = (doc: ChapterDocument) => ({ ...changeData(doc), ownerId: doc.ownerId });
export const modelsData = (doc: ChapterDocument) => ({ ...changeData(doc), modelIds: doc.modelIds });
