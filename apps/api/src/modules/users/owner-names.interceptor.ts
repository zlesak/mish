import { Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { mergeMap, type Observable } from 'rxjs';
import { kitState, ProblemException, type Principal } from '@mish/service-kit';
import { UsersPublicApi } from './public-api';

interface Item {
  readonly creatorName: string | null;
  readonly ownerId?: string | null;
  readonly ownerIds?: readonly string[];
}

const isItem = (value: object): value is Item => 'creatorName' in value && ('ownerId' in value || 'ownerIds' in value);

const STAFF = ['teacher', 'admin'] as const;
/** The query parameters and sort fields of the listings that go by who created an item. */
const CREATOR_FILTERS = ['creatorId', 'creatorName'];

const isStaff = (principal: Principal | undefined): boolean => STAFF.some((role) => principal?.roles.has(role));

/**
 * Names the current owner of the chapters, models, quizzes and courses of a response, with one read of `users` for the
 * whole page. Teachers and admins get `ownerName` (a course `ownerNames`, in the order of `ownerIds`) beside the
 * creator. Students get the owner's name only: `creatorId` and `creatorName` are null, and a listing filtered or
 * sorted by the creator is refused to them. A course keeps its owners' names from them. An owner nobody knows is null;
 * when the names cannot be read, they are left out.
 */
@Injectable()
export class OwnerNamesInterceptor implements NestInterceptor {
  private readonly logger = new Logger(OwnerNamesInterceptor.name);

  constructor(private readonly users: UsersPublicApi) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    const staff = isStaff(kitState(request).principal);
    const { query } = request;
    const byCreator =
      CREATOR_FILTERS.some((name) => query[name] !== undefined) ||
      CREATOR_FILTERS.some((name) => query['sortBy'] === name);
    if (!staff && byCreator) throw new ProblemException({ code: 'ROLE_REQUIRED', params: { roles: [...STAFF] } });
    return next.handle().pipe(mergeMap((body: unknown) => this.named(body, staff)));
  }

  private async named(body: unknown, staff: boolean): Promise<unknown> {
    const ids: string[] = [];
    walk(body, (item) => {
      if (typeof item.ownerId === 'string') ids.push(item.ownerId);
      else if (staff) ids.push(...(item.ownerIds ?? []));
      return item;
    });
    // A name that cannot be read leaves the answer without it: a 5xx after a write would read as a lost save.
    const read = ids.length === 0 ? Promise.resolve(new Map<string, string>()) : this.users.displayNames(ids);
    const names = await read.catch((e: unknown) => {
      this.logger.warn({ 'event.dataset': 'mish.users', err: e }, 'owners not named');
      return undefined;
    });
    const name = (id: string): string | null => names?.get(id) ?? null;
    return walk(body, (item) => {
      const shown = staff ? item : { ...item, creatorId: null, creatorName: null };
      if (names === undefined) return shown;
      if (item.ownerIds !== undefined) return staff ? { ...shown, ownerNames: item.ownerIds.map(name) } : shown;
      return { ...shown, ownerName: typeof item.ownerId === 'string' ? name(item.ownerId) : null };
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
