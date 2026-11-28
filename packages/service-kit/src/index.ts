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
export { ConfigError, configSchema, loadConfig, type AppConfig } from './config/config';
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
} from './audit/audit';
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
  READINESS_CACHE_MS,
  ServiceKitModule,
  type ServiceKitOptions,
} from './nest/service-kit.module';
export { MALFORMED_BODY } from './nest/body';
export { KIT_AUDIT, KIT_CONFIG, KIT_LOGGER, KIT_MATRIX, KIT_MONGO } from './nest/tokens';
