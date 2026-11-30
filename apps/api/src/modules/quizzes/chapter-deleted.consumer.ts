import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession } from 'mongodb';
import { OutboxRelay, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import { QuizzesService } from './quizzes.service';

export const CHAPTER_DELETED_CONSUMER = 'quizzes.chapter-deleted';

/**
 * ChapterDeleted → detach the chapter's quizzes (QZ-031, CH-009, docs/events.md). Idempotent by eventId (the relay's
 * dedup record commits with these writes, AS-04) and by the tombstone in the chapter guard (a repeated or older
 * delivery changes nothing). Each detached quiz emits QuizChanged, so `assessment`'s owner projection stays in step.
 */
@Injectable()
export class ChapterDeletedConsumer implements OnModuleInit, EventConsumer {
  readonly name = CHAPTER_DELETED_CONSUMER;
  readonly types = ['ChapterDeleted'] as const;

  constructor(
    private readonly relay: OutboxRelay,
    private readonly quizzes: QuizzesService,
  ) {}

  onModuleInit(): void {
    this.relay.register(this);
  }

  async handle(event: EventEnvelope, session: ClientSession): Promise<void> {
    const data = (event.data ?? {}) as { chapterId?: unknown; version?: unknown };
    // QZ-031: a blank id does nothing; a malformed event can never succeed, so it is dropped rather than retried.
    if (typeof data.chapterId !== 'string' || data.chapterId.trim() === '' || typeof data.version !== 'number') return;
    await this.quizzes.detachChapter(data.chapterId, data.version, session);
  }
}
