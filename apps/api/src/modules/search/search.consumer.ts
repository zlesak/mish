import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, MongoClient } from 'mongodb';
import {
  KIT_LOGGER,
  KIT_MONGO,
  OutboxRelay,
  type EventConsumer,
  type EventEnvelope,
  type Logger,
} from '@mish/service-kit';
import { ChaptersPublicApi } from '../chapters';
import { applyEntry, entries, liveEntry, tombstone } from './search-entry';

/** docs/events.md: the part of `ChapterCreated` / `ChapterUpdated` / `ChapterDeleted` the index uses (version 1). */
interface ChapterEventData {
  chapterId: string;
  version: number;
}

export const SEARCH_CONSUMER = 'search.chapters';

/**
 * Keeps the search projection current (R26, docs/events.md). Events carry no content (T-B3-06), so on a change the
 * consumer reads the chapter's current data through ChaptersPublicApi and indexes that; it is therefore independent of
 * order by itself, and uses the versions only to skip needless reads. Idempotent by eventId (the relay's dedup record
 * commits with these writes, AS-04) and by version: a repeated or older event changes nothing. ChapterDeleted leaves a
 * tombstone, so neither a delayed change nor a reindex that read the chapter before it was deleted brings it back.
 */
@Injectable()
export class SearchConsumer implements OnModuleInit, EventConsumer {
  readonly name = SEARCH_CONSUMER;
  readonly types = ['ChapterCreated', 'ChapterUpdated', 'ChapterDeleted'] as const;

  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly relay: OutboxRelay,
    private readonly chapters: ChaptersPublicApi,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    const collection = entries(this.mongo.db());
    const data = event.data as ChapterEventData;
    const now = new Date();
    if (event.type === 'ChapterDeleted') {
      await applyEntry(collection, tombstone(data.chapterId, data.version, now), session);
      return;
    }
    const stored = await collection.findOne({ _id: data.chapterId }, { session, projection: { version: 1 } });
    if (stored !== null && stored.version >= data.version) return;
    const chapter = await this.chapters.getChapterForIndex(data.chapterId);
    // Gone meanwhile: its ChapterDeleted leaves the tombstone; the index never decides access anyway.
    if (chapter === null) return;
    // liveEntry fits ENTRY_BUDGET (DEVCR-PV-11 MAJOR-1): the write cannot fail on size and leave the old text.
    const entry = liveEntry(chapter, now);
    if (entry.partsOmitted)
      this.logger.warn(
        { 'event.dataset': 'mish.search', 'event.action': 'search-parts-omitted', 'chapter.id': chapter.id },
        'search entry over budget: indexed without snippets',
      );
    await applyEntry(collection, entry, session);
  }
}
