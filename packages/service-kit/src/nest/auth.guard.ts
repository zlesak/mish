import {
  Inject,
  Injectable,
  UnsupportedMediaTypeException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { AuditLog } from '../audit/audit';
import type { Principal } from '../auth/principal';
import { bearerToken, type TokenVerifier } from '../auth/token-verifier';
import { checkRole, decide, pendingFilter, type Denial, type ResourceFacts } from '../authz/engine';
import type { PermissionMatrix } from '../authz/matrix';
import { currentContext } from '../logging/context';
import type { Logger } from '../logging/logger';
import { ProblemException } from '../result/problem';
import { refusedMediaType, takesJsonBody } from './body';
import { kitState, OPERATION_KEY, PUBLIC_KEY, type OperationMetadata } from './decorators';
import { KIT_AUDIT, KIT_LOGGER, KIT_MATRIX, KIT_TOKEN_VERIFIER } from './tokens';

/**
 * The checkOrder of docs/security/permissions.yaml (AUTH-021, R10, #368), one order for every module:
 *   authenticate (401) → method (405, methodGate before the router) → media type (415) → role gate (403
 *   ROLE_REQUIRED) → load (404) → matrix cell (403 NOT_PERMITTED / 404 denyAs)
 * and only then validation (body pipes run after guards in Nest) and the conditional write in the module.
 * Fail closed: a route that is neither @Public nor bound to a matrix operation is refused.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly moduleRef: ModuleRef,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    @Inject(KIT_TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const request = context.switchToHttp().getRequest<Request>();
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets) === true) {
      // A public operation has no token to check: the media type is its first step.
      this.checkMediaType(context, request);
      return true;
    }
    const operation = this.reflector.getAllAndOverride<OperationMetadata | undefined>(OPERATION_KEY, targets);
    const state = kitState(request);

    // 1. authenticate
    const verified = await this.verifier.verify(bearerToken(request.headers.authorization));
    if (!verified.ok) {
      if (verified.error.rejection === 'keys-unavailable') {
        // Keycloak's keys cannot be had: an outage, not the user's fault. 503 lets the UI say so instead of signing
        // the user out (W4-7), with its own code so the UI tells an outage from an error (W10).
        this.logger.error({ 'event.reason': 'keys-unavailable' }, 'token not checked: realm keys unavailable');
        throw new ProblemException({ code: 'SERVICE_UNAVAILABLE', retryAfterSeconds: 30 });
      }
      this.logger.warn({ 'event.reason': verified.error.rejection }, 'authentication failed');
      throw new ProblemException({ code: 'UNAUTHENTICATED' });
    }
    const principal = verified.value;
    state.principal = principal;
    const ctx = currentContext();
    if (ctx !== undefined) ctx.userId = principal.sub;

    // 2. media type (the method was checked before the router, methodGate)
    this.checkMediaType(context, request);

    if (operation === undefined) {
      // Startup verification normally prevents this; refuse rather than allow an unclassified route.
      this.logger.error({ 'url.path': request.path }, 'route has no @Operation or @Public; refused');
      throw new ProblemException({ code: 'NOT_PERMITTED' });
    }
    state.operation = operation;
    const actions = operation.actions ?? this.matrix.operations.get(operation.operationId) ?? [];

    // 3. role gate (x-mish-roles)
    const role = checkRole(this.matrix, operation.operationId, principal);
    if (!role.ok) this.deny(operation, actions, role.error, principal, undefined);

    // 4. load
    let resource: ResourceFacts | undefined;
    if (operation.load !== undefined) {
      const loader = this.moduleRef.get(operation.load, { strict: false });
      resource = await loader.load(request, principal);
      if (resource === undefined) throw new ProblemException({ code: 'NOT_FOUND' });
      state.resource = resource;
    }

    // 5. matrix cell
    const decision = decide(this.matrix, actions, principal, resource);
    if (!decision.ok) this.deny(operation, actions, decision.error, principal, resource);
    if (decision.value.deferred) {
      if (operation.filter !== true) {
        // The route check refuses this at startup; never let a conditional allow through unapplied.
        this.logger.error({ 'url.path': request.path }, 'conditional allow without load or filter; refused');
        this.deny(
          operation,
          actions,
          { code: 'NOT_PERMITTED', reason: 'conditional cell without load or filter' },
          principal,
          undefined,
        );
      }
      state.filter = pendingFilter(this.matrix, actions, principal);
    } else if (operation.filter === true) {
      state.filter = pendingFilter(this.matrix, actions, principal);
    }
    return true;
  }

  /** checkOrder `media-type` (#368): a JSON operation takes only application/json; uploads read the stream themselves. */
  private checkMediaType(context: ExecutionContext, request: Request): void {
    if (takesJsonBody(context.getClass(), context.getHandler()) && refusedMediaType(request)) {
      throw new UnsupportedMediaTypeException();
    }
  }

  /** AUD-005: every refused attempt by a signed-in user is audited as denied, with the reason (AUD-003). */
  private deny(
    operation: OperationMetadata,
    actions: readonly string[],
    denial: Denial,
    principal: Principal,
    resource: ResourceFacts | undefined,
  ): never {
    const entity = resource?.audit ?? (operation.audit === undefined ? undefined : { type: operation.audit.entity });
    this.audit.record({
      action: operation.audit?.action ?? operation.operationId,
      outcome: 'denied',
      userId: principal.sub,
      reason: `${denial.code}: ${denial.reason}`,
      permissions: actions,
      ...(entity === undefined ? {} : { entity }),
    });
    throw new ProblemException(
      denial.params === undefined ? { code: denial.code } : { code: denial.code, params: denial.params },
    );
  }
}
