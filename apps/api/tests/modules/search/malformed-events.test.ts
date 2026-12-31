import 'reflect-metadata';
import { SearchConsumer } from '../../../src/modules/search/search.consumer';
import { refusesMalformedEvents, untouchable } from '../../shared/malformed-events';

refusesMalformedEvents([new SearchConsumer(untouchable, untouchable, untouchable, untouchable)]);
