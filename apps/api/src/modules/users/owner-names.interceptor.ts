import { Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { mergeMap, type Observable } from 'rxjs';
import { kitState, type Principal } from '@mish/service-kit';
import { UsersPublicApi } from './public-api';

interface Item {
  readonly creatorName: string | null;
  readonly ownerId?: string | null;
  readonly ownerIds?: readonly string[];
}

const isItem = (value: object): value is Item => 'creatorName' in value && ('ownerId' in value || 'ownerIds' in value);

/**
 * Names the current owner of the chapters, models, quizzes and courses of a response, with one read of `users` for the
 * whole page. Teachers and admins get `ownerName` (a course `ownerNames`, in the order of `ownerIds`) beside
 * `creatorName`. Anybody else gets one name only: the owner's as `ownerName`, `creatorName` null; of a course, which
 * may have more owners, nothing is added. A name nobody knows is null.
 */
@Injectable()
export class OwnerNamesInterceptor implements NestInterceptor {
  private readonly logger = new Logger(OwnerNamesInterceptor.name);

  constructor(private readonly users: UsersPublicApi) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const { principal } = kitState(context.switchToHttp().getRequest<Request>());
    return next.handle().pipe(mergeMap((body: unknown) => this.named(body, principal)));
  }

  private async named(body: unknown, principal: Principal | undefined): Promise<unknown> {
    const staff = principal?.roles.has('teacher') === true || principal?.roles.has('admin') === true;
    const ids: string[] = [];
    walk(body, (item) => {
      if (typeof item.ownerId === 'string') ids.push(item.ownerId);
      else if (staff) ids.push(...(item.ownerIds ?? []));
      return item;
    });
    // A name that cannot be read leaves the answer without it: a 5xx after a write would read as a lost save.
    const names = await this.users.displayNames(ids).catch((e: unknown) => {
      this.logger.warn({ 'event.dataset': 'mish.users', err: e }, 'owners not named');
      return new Map<string, string>();
    });
    const name = (id: string): string | null => names.get(id) ?? null;
    return walk(body, (item) => {
      if (item.ownerIds !== undefined) return staff ? { ...item, ownerNames: item.ownerIds.map(name) } : item;
      const ownerName = typeof item.ownerId === 'string' ? name(item.ownerId) : null;
      return { ...item, ownerName, ...(staff ? {} : { creatorName: null }) };
    });
  }
}

/** The places of a response that hold items: itself, an array, `elements`, and `chapter` (publish, reading progress). */
function walk(value: unknown, map: (item: Item) => unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => walk(v, map));
  if (typeof value !== 'object' || value === null) return value;
  if (isItem(value)) return map(value);
  const holder = value as { elements?: unknown; chapter?: unknown };
  return {
    ...holder,
    ...(holder.elements === undefined ? {} : { elements: walk(holder.elements, map) }),
    ...(holder.chapter === undefined ? {} : { chapter: walk(holder.chapter, map) }),
  };
}
