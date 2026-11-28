import { Inject, Injectable, RequestMethod, type OnApplicationBootstrap } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { isConditional } from '../authz/engine';
import type { PermissionMatrix } from '../authz/matrix';
import {
  listFilterFactory,
  OPERATION_KEY,
  PUBLIC_KEY,
  PUBLIC_OPERATION_KEY,
  type OperationMetadata,
} from './decorators';
import { KIT_MATRIX } from './tokens';

/**
 * The only routes a bare `@Public()` may sit on (method + path without the global prefix): the health probes and the
 * ping of the M1 exit module (W11). Any other open route must name an operation of the matrix `public:` list.
 */
export const PROBE_ROUTES: readonly string[] = ['GET health', 'GET health/live', 'GET health/ready', 'GET ping'];

/**
 * The route's path without the global prefix, or undefined when the controller or the method declares several paths
 * (an array): such a route is really several routes, so it cannot be one probe or one public operation.
 */
function routePath(controller: unknown, handler: unknown): string | undefined {
  const parts: string[] = [];
  for (const target of [controller, handler]) {
    const p = (Reflect.getMetadata(PATH_METADATA, target as object) ?? '') as string | string[];
    if (Array.isArray(p)) {
      if (p.length !== 1) return undefined;
      parts.push(p[0] ?? '');
    } else parts.push(p);
  }
  return parts
    .flatMap((p) => p.split('/'))
    .filter((p) => p !== '')
    .join('/');
}

/**
 * Fail fast at startup: every route is either @Public or bound by @Operation to an operation of the permission
 * matrix (and its `actions` subset belongs to that operation). An unbound route would otherwise reach production with
 * whatever checks its author remembered.
 */
@Injectable()
export class RouteCheck implements OnApplicationBootstrap {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    private readonly reflector: Reflector,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  onApplicationBootstrap(): void {
    const problems = this.problems();
    if (problems.length > 0) throw new Error(`Routes not bound to the permission matrix: ${problems.join('; ')}`);
  }

  problems(): string[] {
    const problems: string[] = [];
    const publicBindings = new Map<string, number>();
    for (const wrapper of this.discovery.getControllers()) {
      const instance = wrapper.instance as object | undefined;
      if (instance === undefined || instance === null) continue;
      // A public operation is one route; on a class it would make every method of the controller anonymous.
      if (Reflect.getMetadata(PUBLIC_OPERATION_KEY, wrapper.metatype as object) !== undefined) {
        problems.push(`${wrapper.name}: @Public(op) only on a method, not on the controller class`);
      }
      const prototype = Object.getPrototypeOf(instance) as object;
      for (const name of this.scanner.getAllMethodNames(prototype)) {
        const handler = (prototype as Record<string, unknown>)[name] as (...args: unknown[]) => unknown;
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number] ?? '?';
        const where = `${wrapper.name}.${name} (${method})`;
        const targets = [handler, wrapper.metatype as object];
        const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets as never) === true;
        const operation = this.reflector.getAllAndOverride<OperationMetadata | undefined>(
          OPERATION_KEY,
          targets as never,
        );
        if (isPublic && operation !== undefined) problems.push(`${where}: both @Public and @Operation`);
        if (isPublic) {
          const path = routePath(wrapper.metatype, handler);
          const publicOp = Reflect.getMetadata(PUBLIC_OPERATION_KEY, handler) as string | undefined;
          if (path === undefined) {
            problems.push(`${where}: a public route must have one path, not an array`);
          } else if (publicOp === undefined) {
            if (!PROBE_ROUTES.includes(`${method} ${path}`))
              problems.push(
                `${where}: @Public() without an operation is only for the probes ${PROBE_ROUTES.join(', ')}`,
              );
          } else {
            // F1: the listed operation binds exactly its contract route (method + path), and only once.
            const route = this.matrix.publicRoutes.get(publicOp);
            if (route === undefined) problems.push(`${where}: ${publicOp} is not in the matrix public list`);
            else if (route.method !== method || route.path !== path) {
              problems.push(
                `${where}: ${publicOp} is ${route.method} ${route.path} in the matrix public list, not ${method} ${path}`,
              );
            }
            publicBindings.set(publicOp, (publicBindings.get(publicOp) ?? 0) + 1);
          }
          continue;
        }
        if (operation === undefined) {
          problems.push(`${where}: no @Operation or @Public`);
          continue;
        }
        const actions = this.matrix.operations.get(operation.operationId);
        if (actions === undefined) {
          problems.push(`${where}: operation ${operation.operationId} is not in the permission matrix`);
          continue;
        }
        for (const a of operation.actions ?? []) {
          if (!actions.includes(a)) problems.push(`${where}: action ${a} does not belong to ${operation.operationId}`);
        }
        if (operation.actions !== undefined && operation.actions.length === 0) problems.push(`${where}: empty actions`);
        // W4-1: a conditional cell cannot be decided without the object. Either load it, or (GET lists only) take the
        // pending conditions as a filter; otherwise a conditional allow would let every holder of the role through.
        const effective = operation.actions ?? actions;
        if (operation.filter === true && method !== 'GET')
          problems.push(`${where}: filter is only for GET list routes`);
        if (operation.filter === true && operation.load !== undefined) problems.push(`${where}: both load and filter`);
        // The opt-in must consume the conditions: a route that never reads them (e.g. a detail GET) would drop them.
        if (operation.filter === true && !takesListFilter(wrapper.metatype, name)) {
          problems.push(`${where}: filter: true needs a @ListFilter() parameter that applies the conditions`);
        }
        if (isConditional(this.matrix, effective) && operation.load === undefined && operation.filter !== true) {
          problems.push(
            `${where}: ${operation.operationId} has conditional cells; add load (or filter: true on a GET list)`,
          );
        }
      }
    }
    for (const [op, count] of publicBindings) {
      if (count > 1) problems.push(`${op} is bound by ${count} routes; a public operation is exactly one route`);
    }
    return problems;
  }
}

function takesListFilter(metatype: unknown, method: string): boolean {
  if (typeof metatype !== 'function') return false;
  const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, metatype, method) ?? {}) as Record<
    string,
    { factory?: unknown }
  >;
  return Object.values(args).some((a) => a.factory === listFilterFactory);
}
