import 'reflect-metadata';
import { UsageConsumer } from '../../../src/modules/models/usage.consumer';
import { refusesMalformedEvents, untouchable } from '../../shared/malformed-events';

refusesMalformedEvents([new UsageConsumer(untouchable, untouchable)]);
