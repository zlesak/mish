import 'reflect-metadata';
import { ChapterIssuesConsumer } from '../../../src/modules/chapters/chapter-issues.consumer';
import { CourseGrantsConsumer } from '../../../src/modules/chapters/course-grants.consumer';
import { GroupDeletedConsumer } from '../../../src/modules/chapters/group-deleted.consumer';
import { refusesMalformedEvents, untouchable } from '../../shared/malformed-events';

refusesMalformedEvents([
  new ChapterIssuesConsumer(untouchable, untouchable, untouchable),
  new CourseGrantsConsumer(untouchable, untouchable),
  new GroupDeletedConsumer(untouchable, untouchable),
]);
