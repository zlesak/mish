import { Body, Controller, Get, Injectable, Param, Post, Put } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import {
  CurrentPrincipal,
  err,
  LoadedResource,
  ok,
  Operation,
  unwrap,
  ZodBody,
  type AppError,
  type Principal,
  type ResourceFacts,
  type ResourceLoader,
  type Result,
} from '@mish/service-kit';

/**
 * Sample "ping items": shows how a module uses the kit (loader → matrix → body validation → domain rule as Result).
 * Its operations exist only in the test fixture tests/modules/ping/ping-matrix.fixture.yaml, so the app mounts it only through
 * PingModule.withSampleItems() in tests; the startup route check would refuse it against the real matrix.
 */
export interface PingItem {
  readonly id: string;
  name: string;
  readonly ownerId: string | null;
  state: 'draft' | 'published';
}

@Injectable()
export class PingItemStore {
  readonly items = new Map<string, PingItem>();
}

@Injectable()
export class PingItemLoader implements ResourceLoader {
  constructor(private readonly store: PingItemStore) {}

  async load(request: Request): Promise<ResourceFacts | undefined> {
    const item = this.store.items.get(String(request.params['id']));
    if (item === undefined) return undefined;
    return {
      entity: item,
      ownerId: item.ownerId,
      conditions: { published: item.state === 'published', draft: item.state === 'draft' },
      audit: { type: 'ping-item', id: item.id, name: item.name },
    };
  }
}

const itemBody = z.strictObject({ name: z.string().trim().min(1).max(40) });
type ItemBody = z.infer<typeof itemBody>;

/** Domain rule (422 VALIDATION_FAILED, after authorization): names are unique. */
function rename(store: PingItemStore, item: PingItem, name: string): Result<PingItem, AppError> {
  const taken = [...store.items.values()].some((other) => other.id !== item.id && other.name === name);
  if (taken)
    return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/name', code: 'NAME_TAKEN', params: { name } }] });
  item.name = name;
  return ok(item);
}

@Controller('ping/items')
export class PingItemsController {
  constructor(private readonly store: PingItemStore) {}

  @Get(':id')
  @Operation('getPingItem', { load: PingItemLoader })
  get(@LoadedResource() resource: ResourceFacts): PingItem {
    return resource.entity as PingItem;
  }

  @Post()
  @Operation('createPingItem', { audit: { action: 'create', entity: 'ping-item' } })
  create(@Body(new ZodBody(itemBody)) body: ItemBody, @CurrentPrincipal() principal: Principal): PingItem {
    const item: PingItem = {
      id: `p${this.store.items.size + 1}`,
      name: body.name,
      ownerId: principal.sub,
      state: 'draft',
    };
    this.store.items.set(item.id, item);
    return item;
  }

  @Put(':id')
  @Operation('updatePingItem', { load: PingItemLoader, audit: { action: 'update', entity: 'ping-item' } })
  update(
    @Param('id') _id: string,
    @Body(new ZodBody(itemBody)) body: ItemBody,
    @LoadedResource() resource: ResourceFacts,
  ): PingItem {
    return unwrap(rename(this.store, resource.entity as PingItem, body.name));
  }

  @Post(':id/review')
  @Operation('reviewPingItem', { load: PingItemLoader })
  review(): { reviewed: true } {
    return { reviewed: true };
  }
}
