import { currentContext } from '../logging/context';
import type { Logger } from '../logging/logger';

/** AUD-003: lower-case action and outcome. */
export type AuditOutcome = 'success' | 'denied' | 'failure';

export interface AuditEntity {
  readonly type: string;
  readonly id?: string;
  /** Entity name only, never content the user wrote (AUD-003). */
  readonly name?: string;
}

export interface AuditEvent {
  /** e.g. create, update, delete, submit, download, or the operationId when no domain verb applies. */
  readonly action: string;
  readonly outcome: AuditOutcome;
  readonly entity?: AuditEntity;
  /** Why it was denied or failed (AUD-003): a ProblemCode or a short technical reason. */
  readonly reason?: string;
  /** Matrix actions the decision was about, e.g. chapter.edit-others. */
  readonly permissions?: readonly string[];
  /** Overrides the request context, e.g. for jobs that run without one. */
  readonly userId?: string;
  /** The file a record is about (ECS `file.*`): its content hash, never its content (R31: a rejected upload). */
  readonly file?: { readonly sha256: string; readonly size?: number };
  /** Antivirus signature of a rejected file (R31): in the audit only, the teacher never sees it. */
  readonly signature?: string;
  /**
   * What a bulk export covered (AUD-010, analytics export): the period and the one filter it was started with and how
   * many records were in it. Typed on purpose (no free-form map), so nothing personal can ride along.
   */
  readonly scope?: AuditScope;
  /** The new state of a learner's objection to analytics (AUD-010): a boolean, never the pseudonym it is stored under. */
  readonly objection?: boolean;
  /**
   * A change of a chapter's collaborators (AUD-012, ADR 0010 R103): whose right changed (`sub`, never a name) and the
   * right before and after it (null = none). Typed, like `scope`.
   */
  readonly collaborator?: AuditCollaborator;
  /** Whom a change of `entity` is about (AUD-015): a user or a group by id, never a name. */
  readonly target?: { readonly type: 'user' | 'group'; readonly id: string };
}

export interface AuditCollaborator {
  readonly userId: string;
  readonly from: string | null;
  readonly to: string | null;
}

export interface AuditScope {
  /** ISO 8601 bounds of the period. */
  readonly from: string;
  readonly to: string;
  readonly filter?: { readonly type: string; readonly id: string };
  readonly count?: number;
}

export const AUDIT_DATASET = 'mish.audit';

/**
 * AUD-009 / R8: a successful file download is not audited (it would bury the writes the audit exists for); denied and
 * failed downloads are.
 */
export function isAudited(event: Pick<AuditEvent, 'action' | 'outcome'>): boolean {
  return !(event.action === 'download' && event.outcome === 'success');
}

/**
 * The audit trail is an ECS log stream with event.dataset = mish.audit (R9), not a collection: same channel and
 * correlation id as the other logs, kept and filtered separately by the log store (#96).
 */
export class AuditLog {
  private readonly logger: Logger;

  constructor(logger: Logger) {
    // Fixed level, independent of LOG_LEVEL: warn/error/silent must not drop denied and failure records (AUD-005, R9).
    this.logger = logger.child({ 'event.dataset': AUDIT_DATASET, 'event.kind': 'event' }, { level: 'info' });
  }

  record(event: AuditEvent): void {
    if (!isAudited(event)) return;
    const userId = event.userId ?? currentContext()?.userId;
    const fields: Record<string, unknown> = {
      'event.action': event.action.toLowerCase(),
      'event.outcome': event.outcome,
    };
    if (userId !== undefined) fields['user.id'] = userId;
    if (event.entity !== undefined) {
      fields['mish.entity.type'] = event.entity.type;
      if (event.entity.id !== undefined) fields['mish.entity.id'] = event.entity.id;
      if (event.entity.name !== undefined) fields['mish.entity.name'] = event.entity.name;
    }
    if (event.reason !== undefined) fields['mish.reason'] = event.reason;
    if (event.permissions !== undefined) fields['mish.permissions'] = [...event.permissions];
    if (event.file !== undefined) {
      fields['file.hash.sha256'] = event.file.sha256;
      if (event.file.size !== undefined) fields['file.size'] = event.file.size;
    }
    if (event.signature !== undefined) fields['mish.malware.signature'] = event.signature;
    if (event.scope !== undefined) {
      fields['mish.scope.from'] = event.scope.from;
      fields['mish.scope.to'] = event.scope.to;
      if (event.scope.filter !== undefined) {
        fields['mish.scope.filter.type'] = event.scope.filter.type;
        fields['mish.scope.filter.id'] = event.scope.filter.id;
      }
      if (event.scope.count !== undefined) fields['mish.scope.count'] = event.scope.count;
    }
    if (event.objection !== undefined) fields['mish.analytics.objection'] = event.objection;
    if (event.collaborator !== undefined) {
      fields['mish.collaborator.id'] = event.collaborator.userId;
      fields['mish.collaborator.from'] = event.collaborator.from;
      fields['mish.collaborator.to'] = event.collaborator.to;
    }
    if (event.target !== undefined) {
      fields['mish.target.type'] = event.target.type;
      fields['mish.target.id'] = event.target.id;
    }
    this.logger.info(fields, `audit ${fields['event.action'] as string} ${event.outcome}`);
  }
}
