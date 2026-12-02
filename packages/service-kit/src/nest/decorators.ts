import { applyDecorators, createParamDecorator, SetMetadata, type ExecutionContext, type Type } from '@nestjs/common';
import type { Request } from 'express';
import type { Principal } from '../auth/principal';
import type { PendingFilter, ResourceFacts } from '../authz/engine';

export type { PendingFilter } from '../authz/engine';

/**
 * Loads the object a route acts on (checkOrder step "load") and states the facts the matrix conditions need. Runs in
 * the guard, after authentication and the role gate and before any body validation (AUTH-021). Return undefined when
 * the object does not exist (404 NOT_FOUND). Do not read or trust the request body here.
 */
export interface ResourceLoader {
  load(request: Request, principal: Principal): Promise<ResourceFacts | undefined>;
}

export interface OperationOptions {
  /**
   * Loads the object, so the matrix conditions (owner, published, …) are checked in the guard. Required when the
   * operation has a conditional cell, unless the route is a filtered list (`filter`).
   */
  readonly load?: Type<ResourceLoader>;
  /**
   * GET list routes only: there is no single object to load, so the guard decides the unconditional cells and hands
   * the remaining conditions to the handler (`@ListFilter()`), which must turn them into the query filter (README:
   * "výpisy nevracejí 403"). The startup route check refuses `filter` on anything but GET and refuses a conditional
   * operation that has neither `load` nor `filter` (otherwise a conditional allow would pass every holder of the role).
   */
  readonly filter?: boolean;
  /** Subset of the operation's matrix actions this route decides on (e.g. edit vs publish in one PUT); default all. */
  readonly actions?: readonly string[];
  /** Audit verb and entity type for denied/failed (and module-recorded successful) calls, e.g. { action: 'delete', entity: 'chapter' }. */
  readonly audit?: { readonly action: string; readonly entity: string };
  /**
   * `Idempotency-Key` handling (OPS-006): `required` where the contract uses IdempotencyKeyRequired (missing → 400),
   * `optional` where it uses IdempotencyKey. Checked after authorization; the same key + request replays the response.
   */
  readonly idempotency?: 'required' | 'optional';
}

export interface OperationMetadata extends OperationOptions {
  readonly operationId: string;
}

export const OPERATION_KEY = 'mish:operation';
export const PUBLIC_KEY = 'mish:public';
export const PUBLIC_OPERATION_KEY = 'mish:public-operation';

/** Binds a route to an operationId of docs/api and the permission matrix. Every route has this or @Public(). */
export const Operation = (operationId: string, options: OperationOptions = {}) =>
  SetMetadata(OPERATION_KEY, { operationId, ...options } satisfies OperationMetadata);

/**
 * A route without authentication. Everything else needs a JWT (AUTH-017). Two forms, both checked at startup
 * (RouteCheck):
 * - `@Public()` – a probe: only GET on PROBE_ROUTES (health, health/live, health/ready, ping); returns no data.
 * - `@Public('<operationId>')` – an operation from the matrix `public:` list (x-mish-public in docs/api, e.g. RUM
 *   intake, R23). The token is ignored; the route itself must limit body size, shape and rate.
 */
export const Public = (operationId?: string) =>
  operationId === undefined
    ? SetMetadata(PUBLIC_KEY, true)
    : applyDecorators(SetMetadata(PUBLIC_KEY, true), SetMetadata(PUBLIC_OPERATION_KEY, operationId));

/** What the guard attaches to the request. */
export interface KitRequestState {
  principal?: Principal;
  resource?: ResourceFacts;
  operation?: OperationMetadata;
  /** Filtered list routes: the conditions the module must apply. */
  filter?: PendingFilter;
}

export const KIT_STATE = Symbol('mish.kit.state');

export function kitState(request: Request): KitRequestState {
  const holder = request as Request & { [KIT_STATE]?: KitRequestState };
  holder[KIT_STATE] ??= {};
  return holder[KIT_STATE];
}

/**
 * The `@Operation` metadata of the route the guard is authorizing (set before the role gate, so a ResourceLoader sees
 * it): its operationId, options and audit verb. A loader that writes its own `denied` record (CRS-019) takes these from
 * here instead of keeping a copy of the controller's routes (#234). Undefined outside an authorized route.
 */
export function currentOperation(request: Request): OperationMetadata | undefined {
  return kitState(request).operation;
}

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const principal = kitState(ctx.switchToHttp().getRequest<Request>()).principal;
  if (principal === undefined) throw new Error('CurrentPrincipal used on a route without authentication');
  return principal;
});

/** The pending conditions of a filtered list route (`@Operation(op, { filter: true })`). */
export function listFilterFactory(_: unknown, ctx: ExecutionContext): PendingFilter {
  const filter = kitState(ctx.switchToHttp().getRequest<Request>()).filter;
  if (filter === undefined) throw new Error('ListFilter used on a route without { filter: true }');
  return filter;
}
export const ListFilter = createParamDecorator(listFilterFactory);

export const LoadedResource = createParamDecorator((_: unknown, ctx: ExecutionContext): ResourceFacts => {
  const resource = kitState(ctx.switchToHttp().getRequest<Request>()).resource;
  if (resource === undefined) throw new Error('LoadedResource used on a route without a loader');
  return resource;
});
