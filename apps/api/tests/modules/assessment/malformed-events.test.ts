import 'reflect-metadata';
import { QuizOwnersConsumer } from '../../../src/modules/assessment/owners.consumer';
import { refusesMalformedEvents, untouchable } from '../../shared/malformed-events';

refusesMalformedEvents([new QuizOwnersConsumer(untouchable, untouchable)]);
