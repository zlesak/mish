// Public API of @mish/service-kit (#17). Modules import only from here.
export { ok, err, type Result } from './result/result';
export {
  PROBLEM_CODES,
  ProblemException,
  statusOf,
  toProblem,
  unwrap,
  type AppError,
  type Problem,
  type ProblemCode,
  type ProblemFieldError,
} from './result/problem';
export { transact, TransactionAbort, withTransaction } from './mongo/transaction';
export { lastSave, versionProblem, type LastSave, type VersionedDocument } from './mongo/version';
export { ConfigError, configSchema, loadConfig, mongoServerSelectionTimeoutMs, type AppConfig } from './config/config';
export { correlationId, currentContext, requestContext, type RequestContext } from './logging/context';
export { createLogger, ECS_VERSION, type Logger, type LoggerOptions } from './logging/logger';
export { REQUEST_ID_HEADER, requestContextMiddleware } from './logging/http';
export {
  AUDIT_DATASET,
  AuditLog,
  isAudited,
  type AuditEntity,
  type AuditEvent,
  type AuditOutcome,
  type AuditScope,
  type AuditCollaborator,
} from './audit/audit';
export { SUBJECT_MAX_LENGTH, subjectSchema } from './auth/subject';
export { ROLES, rolesFromClaims, type Principal, type Role } from './auth/principal';
export {
  ALLOWED_ALGORITHMS,
  bearerToken,
  TokenVerifier,
  type TokenError,
  type TokenRejection,
  type TokenVerifierOptions,
} from './auth/token-verifier';
export { KeysUnavailableError, remoteKeys, type RemoteKeysOptions } from './auth/jwks';
export {
  defaultMatrixPath,
  ENFORCED_CHECK_ORDER,
  loadMatrix,
  MatrixError,
  parseMatrix,
  type Action,
  type Cell,
  type Effect,
  type PermissionMatrix,
} from './authz/matrix';
export {
  checkRole,
  conditionHolds,
  decide,
  requiredRoles,
  type Decision,
  type Denial,
  pendingFilter,
  pendingFilterFor,
  type PendingFilter,
  type ResourceFacts,
} from './authz/engine';
export {
  actionCellCases,
  allActionCellCases,
  cellCases,
  OTHER_USER,
  type CaseOptions,
  type CellCase,
} from './authz/cases';
export {
  checkConsistency,
  loadContractOperations,
  type ConsistencyReport,
  type ContractOperation,
} from './authz/contracts';
export {
  BrokenCircuitError,
  ClientError,
  createBreakerPolicy,
  isTimeoutOrOpen,
  TaskCancelledError,
  type BreakerOptions,
  type BreakerPolicy,
} from './resilience/resilience';
export {
  keycloakCheck,
  mongoCheck,
  readiness,
  type HealthCheck,
  type Readiness,
  type ReadinessResult,
} from './health/health';
export {
  CurrentPrincipal,
  kitState,
  currentOperation,
  ListFilter,
  LoadedResource,
  Operation,
  Public,
  type OperationMetadata,
  type OperationOptions,
  type ResourceLoader,
} from './nest/decorators';
export { ZodBody } from './nest/zod-body.pipe';
export {
  applyServiceKit,
  HealthService,
  type ApplyServiceKitOptions,
  type GatedBodyLimit,
  READINESS_CACHE_MS,
  ServiceKitModule,
  type ServiceKitOptions,
} from './nest/service-kit.module';
export { MALFORMED_BODY, UNREAD_BODY } from './nest/body';
export { KIT_AUDIT, KIT_CONFIG, KIT_LOGGER, KIT_MATRIX, KIT_MONGO } from './nest/tokens';
// Async core (W7): outbox, queue, idempotency, antivirus step, cleanup.
export {
  DomainEventPublisher,
  eventInputSchema,
  OUTBOX_COLLECTION,
  OutsideTransactionError,
  type DomainEventInput,
  type EventEnvelope,
  type EventInput,
  type OutboxDocument,
} from './events/events';
export {
  MalformedEventError,
  readEvent,
  type EventCatalog,
  type EventContract,
  type EventRegistry,
  type ReadEvent,
} from './events/contracts';
export {
  CONSUMED_COLLECTION,
  DEAD_TTL_INDEX,
  isDuplicateKey,
  OUTBOX_DEAD_RETENTION_DAYS_DEFAULT,
  OUTBOX_DEAD_RETENTION_DAYS_MAX,
  OutboxRelay,
  type EventConsumer,
  type OutboxRelayOptions,
} from './outbox/relay';
export { holdOutboxEntry, purgeOutbox, type OutboxPurgeFilter } from './outbox/purge';
// Learning analytics (ADR 0008 R72/R73, AN-2): the pseudonym, the closed statement and the producers' publisher.
export { DEV_ANALYTICS_LEARNER_KEY, LEARNER_KEY_PATTERN, learnerKey } from './learning/learner-key';
export {
  CLOSED_TOKEN,
  LEARNING_EVENT_TYPE,
  LEARNING_EVENT_VERSION,
  LEARNING_OBJECT_TYPES,
  LEARNING_VERBS,
  learningStatementSchema,
  MAX_QUESTIONS_PER_STATEMENT,
  MAX_TOKENS_PER_ANSWER,
  type LearningEventData,
  type LearningObjectType,
  type LearningStatement,
  type LearningVerb,
} from './learning/statement';
export {
  LearningEventPublisher,
  type LearningEventPublisherOptions,
  type LearningRecordInput,
} from './learning/publisher';
export {
  backoffMs,
  DEFAULT_JOB_OPTIONS,
  JOBS_COLLECTION,
  JobQueue,
  JobTimeoutError,
  LeaseLostError,
  QueueWorker,
  type EnqueueInput,
  type JobContext,
  type JobDocument,
  type JobHandler,
  type JobKindOptions,
  type ScanRetry,
  type JobState,
  type QueueWorkerOptions,
} from './queue/queue';
export {
  noteIdempotentWrite,
  canonicalJson,
  IDEMPOTENCY_COLLECTION,
  IDEMPOTENCY_KEY,
  IDEMPOTENT_REPLAY_HEADER,
  type IdempotencyMode,
  type IdempotencyOptions,
} from './idempotency/idempotency';
export {
  ClamdScanner,
  parseClamdReply,
  virusScanStep,
  VirusScanUnavailableError,
  type ClamdOptions,
  type ScanVerdict,
  type VirusScanner,
} from './antivirus/clamd';
export { CLEANUP_JOB, CleanupRegistry, type CleanupTask } from './async/cleanup';
export { DATABASE_RETRY_AFTER_S, isCommitUnknown, isDatabaseUnavailable } from './resilience/database-errors';
export { KIT_WORKER_MONGO } from './async/async-kit';
