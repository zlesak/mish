import { z } from 'zod';
import type { Problem } from '@mish/service-kit';

/**
 * The async operation resource (docs/api/operations.yaml, common.yaml `Operation`, OPS-001..007). Stored in the
 * module's collection `operations` (AR-02: the collection name is the module prefix).
 */
export const OPERATIONS_COLLECTION = 'operations';

export const OPERATION_KINDS = [
  'file-check',
  'model-processing',
  'chapter-import-moodle',
  'search-reindex',
  'personal-data-erasure',
  'analytics-export',
] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];

export const OPERATION_STATES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type OperationState = (typeof OPERATION_STATES)[number];
export const TERMINAL_STATES: readonly OperationState[] = ['succeeded', 'failed', 'cancelled'];
export const isTerminal = (state: OperationState): boolean => TERMINAL_STATES.includes(state);

export interface OperationProgress {
  readonly percent: number | null;
  readonly step?: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface OperationResource {
  readonly type: 'model' | 'model-upload' | 'chapter' | 'search-index' | 'user' | 'learning-export';
  readonly id: string;
  /** Valid only after `succeeded` (contract). */
  readonly location?: string;
}

export interface OperationDocument {
  _id: string;
  kind: OperationKind;
  state: OperationState;
  progress: OperationProgress | null;
  resource: OperationResource | null;
  /** Kind-specific result after succeeded (common.yaml `Operation.result`, e.g. FileCheckResult); absent = null. */
  result?: unknown;
  error: Problem | null;
  /** The kind allows cancelling at all (registration); the state decides the rest (OPS-004). */
  kindCancellable: boolean;
  cancelRequested: boolean;
  initiatorId: string;
  /**
   * What the job was started with, for the clean-up of a failed operation whose job is gone (#522); ids only, never
   * served. Absent on an operation finished when created.
   */
  input?: unknown;
  /**
   * The unfinished operation's place in the periodic clean-up (#522): when it last looked at it, at first when the
   * operation was started. Absent on an operation finished when created.
   */
  checkedAt?: Date;
  created: Date;
  updated: Date | null;
  finished: Date | null;
  /** Bumped on every change: the SSE event id (OPS-005, Last-Event-ID). */
  seq: number;
}

/** The contract shape (common.yaml `Operation`). */
export interface OperationView {
  readonly id: string;
  readonly kind: OperationKind;
  readonly state: OperationState;
  readonly progress: OperationProgress | null;
  readonly resource: OperationResource | null;
  readonly result: unknown;
  readonly error: Problem | null;
  readonly cancellable: boolean;
  readonly initiatorId: string;
  readonly created: string;
  readonly updated: string | null;
  readonly finished: string | null;
}

export function toView(doc: OperationDocument): OperationView {
  return {
    id: doc._id,
    kind: doc.kind,
    state: doc.state,
    progress: doc.progress,
    // `resource.location` is valid only after succeeded.
    resource:
      doc.resource === null
        ? null
        : doc.state === 'succeeded' || doc.resource.location === undefined
          ? doc.resource
          : { type: doc.resource.type, id: doc.resource.id },
    result: doc.state === 'succeeded' ? (doc.result ?? null) : null,
    error: doc.state === 'failed' ? doc.error : null,
    cancellable: doc.kindCancellable && !isTerminal(doc.state),
    initiatorId: doc.initiatorId,
    created: doc.created.toISOString(),
    updated: doc.updated?.toISOString() ?? null,
    finished: doc.finished?.toISOString() ?? null,
  };
}

/** API paths are served under /api (apps/api configure-app.ts, nginx forwards /api/... unchanged). */
export const operationLocation = (id: string): string => `/api/operations/${id}`;

/** common.yaml `Id`. A malformed id cannot exist: 400 REQUEST_INVALID (contract). */
export const operationIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
  state: z.enum(OPERATION_STATES).optional(),
  kind: z.enum(OPERATION_KINDS).optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export const STEP = /^[A-Z][A-Z0-9_]*$/;
