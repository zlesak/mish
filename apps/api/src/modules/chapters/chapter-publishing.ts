import { ObjectId, type ClientSession } from 'mongodb';
import { checkChapter } from '@mish/content';
import {
  err,
  ok,
  TransactionAbort,
  versionProblem,
  type AppError,
  type AuditLog,
  type DomainEventPublisher,
  type Principal,
  type Result,
} from '@mish/service-kit';
import { parseInterval } from '../../shared/grant-input';
import type { ModelsPublicApi } from '../models';
import { grantActive } from '../../shared/grant-input';
import {
  MAX_ACCESS_GRANTS,
  toView,
  type AccessGrantDocument,
  type ChapterDocument,
  type ChapterView,
  type PublishAccess,
} from './chapter';
import { directGrant, grantLimit } from './chapter-access-grants';
import { auditSample, clearSample } from './sample/sample';
import type { ChapterStore } from './chapter-store';
import { audited, emit, modelsData, requirePublished, updatedData } from './chapter-writes';
import { GroupGuards } from './group-guards';
import type { GroupDirectory } from './ports';
import { findingErrors, loadAreas, shownModels, toContentFindings } from './validate';

export interface ChapterPublication {
  readonly chapter: ChapterView;
  readonly warnings: ReturnType<typeof toContentFindings>;
}

/** publishChapter and unpublishChapter (#47, CRS-013, CRS-023). */
export class ChapterPublishing {
  constructor(
    private readonly store: ChapterStore,
    private readonly events: DomainEventPublisher,
    private readonly audit: AuditLog,
    private readonly models: ModelsPublicApi,
    private readonly groups: GroupDirectory,
  ) {}

  /**
   * publishChapter (#47): content check (errors → CONTENT_INVALID, warnings returned for the dialog), every model of the
   * chapter published (MODEL_NOT_PUBLISHED with names), then draft → published. Publishing alone adds no grant
   * (CRS-013; no `access`, or `existing`); "all signed-in" only when `access` says `all-authenticated`. An already
   * published chapter stays as it is.
   *
   * #248, CRS-023: with `access.audience = 'selected'` the chosen groups and students get their grants instead, in the
   * same conditional update that publishes (one document write: there is no moment where the chapter is published
   * with the automatic grant or without the chosen ones). Groups are checked as in createGrant (CRS-019) and their
   * guard documents are written in this transaction (CRS-020); a direct "all signed-in" grant already on the chapter
   * refuses the choice (409 ACCESS_ALL_EXISTS: nothing is deleted silently).
   */
  async publish(
    current: ChapterDocument,
    version: number,
    principal: Principal,
    access?: PublishAccess,
  ): Promise<Result<ChapterPublication, AppError>> {
    // The checks below run on `current` (the loader's read); the transaction publishes only that same version, so a
    // chapter changed in between (even to the version the client sends) is never published unchecked (DEVCR-M2-5
    // MINOR-1).
    if (current.version !== version) {
      return err(versionProblem(current));
    }
    const { areas, missing } = await loadAreas(this.models, current.modelIds);
    const findings = checkChapter(current.content, {
      title: current.name,
      areas,
      ...shownModels(current),
    });
    const errors = findings.filter((f) => f.severity === 'error');
    if (errors.length > 0)
      return err({ code: 'CONTENT_INVALID', errors: findingErrors(current.content, errors, current.mainAreas) });
    const published = await requirePublished(this.models, current.modelIds, missing);
    if (!published.ok) return published;
    const warnings = toContentFindings(findings.filter((f) => f.severity === 'warning'));
    let chosen: AccessGrantDocument[] | null = null;
    const selected = access?.audience === 'selected';
    // CRS-023 (DEVCR MAJOR-1): a choice of readers for an already published chapter is refused, never ignored (its
    // readers change in the access panel). The loaded state is the one written: the write is conditional on this
    // version and every state change raises it.
    if (selected && current.state === 'published') return err(refusedChoice(current));
    if (access?.audience === 'selected') {
      const prepared = await this.chosenGrants(access, principal);
      if (!prepared.ok) return prepared;
      chosen = prepared.value;
    }

    let changed = false;
    let added: readonly AccessGrantDocument[] = [];
    const store = this.store;
    const result = await store.write(current._id, version, async (session, before) => {
      if (before.state === 'published') return before;
      changed = true;
      const hasAll = before.accessGrants.some(
        (g) => g.origin.type === 'direct' && g.target.type === 'all-authenticated',
      );
      // Who is not named gets nothing: without a choice the chapter keeps the access it has (CRS-013).
      let grants: AccessGrantDocument[] = [];
      if (access?.audience === 'all-authenticated') {
        // One that does not apply now (over, or not yet) does not open the chapter: "all" is added beside it.
        const now = new Date();
        const open = before.accessGrants.some(
          (g) => g.origin.type === 'direct' && g.target.type === 'all-authenticated' && grantActive(g, now),
        );
        grants = open ? [] : [allAuthenticatedGrant(before.ownerId ?? before.creatorId)];
      } else if (chosen !== null) {
        if (hasAll) throw new TransactionAbort({ code: 'ACCESS_ALL_EXISTS' });
        await this.guardGroups(session, chosen, access);
        // CRS-042: a chosen reader who already has this very grant keeps it.
        grants = chosen.filter((grant) => !directGrant(before, grant));
        added = grants;
      }
      if (before.accessGrants.length + grants.length > MAX_ACCESS_GRANTS) throw new TransactionAbort(grantLimit());
      const after = await store.set(session, before, { state: 'published' }, grants);
      await emit(this.events, session, 'ChapterUpdated', after, updatedData(after));
      await emit(this.events, session, 'ChapterPublished', after, {
        chapterId: after._id,
        name: after.name,
        version: after.version,
      });
      await emit(this.events, session, 'ChapterModelsChanged', after, modelsData(after));
      return after;
    });
    if (!result.ok) return result;
    if (changed) {
      audited(this.audit, 'publish', result.value);
      for (const grant of added)
        this.audit.record({ action: 'create', outcome: 'success', entity: { type: 'access-grant', id: grant.id } });
    }
    return ok({ chapter: toView(result.value), warnings });
  }

  /**
   * CRS-023: the grants of a `selected` choice, validated before the transaction as createGrant validates one grant:
   * a group the caller may grant (own; an admin: any, CRS-019) else GROUP_NOT_FOUND at its pointer, to after from.
   * A target named twice is granted once.
   */
  private async chosenGrants(
    access: Extract<PublishAccess, { audience: 'selected' }>,
    principal: Principal,
  ): Promise<Result<AccessGrantDocument[], AppError>> {
    const errors: { pointer: string; code: string }[] = [];
    const { validFrom, validTo, reversed } = parseInterval(access);
    const seen = new Set<string>();
    const grants: AccessGrantDocument[] = [];
    for (const [index, target] of access.targets.entries()) {
      const key = target.type === 'user' ? `user:${target.userId}` : `group:${target.groupId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let resolved: AccessGrantDocument['target'];
      if (target.type === 'group') {
        const group = await this.groups.grantableGroup(principal, target.groupId);
        if (group === null) {
          errors.push({ pointer: `/access/targets/${index}/groupId`, code: 'GROUP_NOT_FOUND' });
          continue;
        }
        resolved = { type: 'group', groupId: group.id };
      } else resolved = { type: 'user', userId: target.userId };
      grants.push({
        id: new ObjectId().toHexString(),
        target: resolved,
        validFrom,
        validTo,
        origin: { type: 'direct' },
        creatorId: principal.sub,
        created: new Date(),
      });
    }
    if (reversed) {
      errors.push({ pointer: '/access/validTo', code: 'ACCESS_GRANT_INTERVAL_INVALID' });
    }
    if (errors.length > 0) return err({ code: 'VALIDATION_FAILED', errors });
    return ok(grants);
  }

  /**
   * CRS-020 for publishing (#248): the guard document of every chosen group is written in the publishing transaction,
   * as createGrant does; a group deleted meanwhile (its tombstone) refuses the whole publication.
   */
  private async guardGroups(
    session: ClientSession,
    grants: readonly AccessGrantDocument[],
    access: PublishAccess | undefined,
  ): Promise<void> {
    const targets = access?.audience === 'selected' ? access.targets : [];
    const guards = new GroupGuards(this.store.db);
    for (const grant of grants) {
      const groupId = grant.target.groupId;
      if (grant.target.type !== 'group' || groupId === undefined) continue;
      if (await guards.hold(groupId, session)) {
        const index = targets.findIndex((t) => t.type === 'group' && t.groupId === groupId);
        throw new TransactionAbort({
          code: 'VALIDATION_FAILED',
          errors: [{ pointer: `/access/targets/${index}/groupId`, code: 'GROUP_NOT_FOUND' }],
        });
      }
    }
  }

  /** unpublishChapter: published → draft; grants stay (they apply again after publishing). */
  async unpublish(current: ChapterDocument, version: number): Promise<Result<ChapterView, AppError>> {
    // The guard decided on `current`: another version, even a newer one (an owner change), is not written on it.
    const store = this.store;
    if (current.version !== version) return err(await store.conflictOrMissing(current._id));
    let changed = false;
    let wasSample = false;
    const result = await store.write(current._id, version, async (session, before) => {
      if (before.state === 'draft') return before;
      changed = true;
      // Publishing it again does not bring the public sample back: an administrator marks it anew.
      wasSample = await clearSample(store.db, before._id, session);
      const after = await store.set(session, before, { state: 'draft' });
      await emit(this.events, session, 'ChapterUpdated', after, updatedData(after));
      await emit(this.events, session, 'ChapterModelsChanged', after, modelsData(after));
      return after;
    });
    if (!result.ok) return result;
    if (changed) audited(this.audit, 'unpublish', result.value);
    if (wasSample) {
      const entity = auditSample(result.value);
      this.audit.record({ action: 'chapter.unpublish-sample', outcome: 'success', entity });
    }
    return ok(toView(result.value));
  }
}

/** CRS-023: "selected" for a published chapter: 409 ACCESS_ALL_EXISTS with a direct "all" grant, else ALREADY_PUBLISHED. */
const refusedChoice = (doc: Pick<ChapterDocument, 'accessGrants'>): AppError => ({
  code: doc.accessGrants.some((g) => g.origin.type === 'direct' && g.target.type === 'all-authenticated')
    ? 'ACCESS_ALL_EXISTS'
    : 'ALREADY_PUBLISHED',
});

function allAuthenticatedGrant(creatorId: string): AccessGrantDocument {
  return {
    id: new ObjectId().toHexString(),
    target: { type: 'all-authenticated' },
    validFrom: null,
    validTo: null,
    origin: { type: 'direct' },
    creatorId,
    created: new Date(),
  };
}
