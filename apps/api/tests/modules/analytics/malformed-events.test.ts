import 'reflect-metadata';
import { LearningRecordedConsumer } from '../../../src/modules/analytics/recorded.consumer';
import { refusesMalformedEvents, untouchable } from '../../shared/malformed-events';

refusesMalformedEvents([new LearningRecordedConsumer(untouchable, untouchable)]);
