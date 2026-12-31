import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ClientSession } from 'mongodb';
import { OutboxRelay, readEvent, type EventConsumer, type EventEnvelope } from '@mish/service-kit';
import { EVENTS } from '../../shared/events';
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
    // QZ-031: a blank id does nothing – it is not an id of the registry, so the event is refused.
    const { data } = readEvent(EVENTS, this.types, event);
    await this.quizzes.detachChapter(data.chapterId, data.version, session);
  }
}
