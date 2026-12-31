import 'reflect-metadata';
import { ChapterDeletedConsumer } from '../../../src/modules/quizzes/chapter-deleted.consumer';
import { QuizModelChangedConsumer } from '../../../src/modules/quizzes/model-changed.consumer';
import { refusesMalformedEvents, untouchable } from '../../shared/malformed-events';

refusesMalformedEvents([
  new ChapterDeletedConsumer(untouchable, untouchable),
  new QuizModelChangedConsumer(untouchable, untouchable),
]);
