import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { KIT_LOGGER, KIT_MONGO, type Logger, type Principal, noteIdempotentWrite } from '@mish/service-kit';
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
    @Inject(KIT_LOGGER) private readonly logger: Logger,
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
        await noteIdempotentWrite(session, { id: view.id });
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
    let failed = 0;
    let withoutParts = 0;
    await ctx.progress(null, 'INDEXING');
    for await (const chapter of this.chapters.iterateChaptersForIndex()) {
      ctx.signal.throwIfAborted();
      // DEVCR-PV-11 MAJOR-1: one chapter that cannot be indexed is logged and counted, never the end of the run. It is
      // left out of `seen`, so the clean-up below removes its old entry: no outdated text stays searchable.
      const session = ctx.client.startSession();
      try {
        const entry = liveEntry(chapter, new Date());
        await session.withTransaction(() => applyEntry(collection, entry, session, { replaceSameVersion: true }));
        seen.push(chapter.id);
        if (entry.partsOmitted) withoutParts++;
      } catch (error) {
        ctx.signal.throwIfAborted();
        failed++;
        this.logger.warn(
          {
            'event.dataset': 'mish.search',
            'event.action': 'search-reindex-failed',
            'chapter.id': chapter.id,
            'error.message': error instanceof Error ? error.message : String(error),
          },
          'search reindex: chapter not indexed',
        );
      } finally {
        await session.endSession();
      }
    }
    // Entries of chapters that are not in the primary data (e.g. an index restored from an older backup), or that
    // failed above. Entries written after the start (by the consumer) and tombstones stay.
    await collection.deleteMany({ _id: { $nin: seen }, deleted: false, indexedAt: { $lt: startedAt } });
    this.logger.info(
      {
        'event.dataset': 'mish.search',
        'event.action': 'search-reindex-done',
        'search.indexed': seen.length,
        'search.failed': failed,
        'search.without_parts': withoutParts,
      },
      'search reindex finished',
    );
    return RESOURCE;
  }
}
