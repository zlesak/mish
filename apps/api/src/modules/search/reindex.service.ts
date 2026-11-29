import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { KIT_MONGO, type Principal } from '@mish/service-kit';
import { ChaptersPublicApi } from '../chapters';
import { OperationsService, toView, type OperationContext, type OperationView } from '../operations';
import { applyEntry, entries, liveEntry, SEARCH_STATE_COLLECTION } from './search-entry';

interface SearchStateDocument {
  _id: 'reindex';
  operationId: string;
}

const RESOURCE = { type: 'search-index', id: 'chapters' } as const;

/**
 * reindexSearch (search.yaml, R26, comment F08): rebuilds the index from **primary data** — every chapter read through
 * ChaptersPublicApi — as the operation `search-reindex`. At most one runs: the state document names the running
 * operation and a second request gets that one (both requests write the state document in their transactions, so a
 * race conflicts and the retry sees the winner). Searching keeps answering from the old index during the rebuild:
 * entries are replaced one by one (each in its own transaction, version-checked against the consumer), and only at the
 * end are entries of chapters that no longer exist removed.
 */
@Injectable()
export class ReindexService implements OnModuleInit {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly operations: OperationsService,
    private readonly chapters: ChaptersPublicApi,
  ) {}

  onModuleInit(): void {
    this.operations.registerKind<Record<string, never>>('search-reindex', {
      cancellable: false,
      concurrency: 1,
      run: (ctx) => this.run(ctx),
    });
  }

  /** Starts a reindex, or returns the one that is queued or running. */
  async start(principal: Principal): Promise<OperationView> {
    const state = this.mongo.db().collection<SearchStateDocument>(SEARCH_STATE_COLLECTION);
    const session = this.mongo.startSession();
    try {
      return await session.withTransaction(async () => {
        const current = await state.findOne({ _id: 'reindex' }, { session });
        if (current !== null) {
          const running = await this.operations.get(current.operationId);
          if (running !== null && (running.state === 'queued' || running.state === 'running')) return toView(running);
        }
        const view = await this.operations.start(session, {
          kind: 'search-reindex',
          initiatorId: principal.sub,
          input: {},
          resource: RESOURCE,
        });
        await state.updateOne({ _id: 'reindex' }, { $set: { operationId: view.id } }, { session, upsert: true });
        return view;
      });
    } finally {
      await session.endSession();
    }
  }

  private async run(ctx: OperationContext<Record<string, never>>) {
    const collection = entries(ctx.db);
    const startedAt = new Date();
    const seen: string[] = [];
    await ctx.progress(null, 'INDEXING');
    for await (const chapter of this.chapters.iterateChaptersForIndex()) {
      ctx.signal.throwIfAborted();
      seen.push(chapter.id);
      const session = ctx.client.startSession();
      try {
        await session.withTransaction(() =>
          applyEntry(collection, liveEntry(chapter, new Date()), session, { replaceSameVersion: true }),
        );
      } finally {
        await session.endSession();
      }
    }
    // Entries of chapters that are not in the primary data (e.g. an index restored from an older backup). Entries
    // written after the start (by the consumer) and tombstones stay.
    await collection.deleteMany({ _id: { $nin: seen }, deleted: false, indexedAt: { $lt: startedAt } });
    return RESOURCE;
  }
}
