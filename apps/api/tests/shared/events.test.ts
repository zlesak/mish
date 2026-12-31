import type { ClientSession } from 'mongodb';
import { describe, expect, it } from 'vitest';
import type { DomainEventPublisher } from '@mish/service-kit';
import '../../src/shared/events';

// docs/events.md: the registry types `publish`, so a producer with another shape does not compile. The proof is the
// type check of this file (`tsc --noEmit`): an `@ts-expect-error` that no longer errs fails it. Nothing runs.

export function producers(publisher: DomainEventPublisher, session: ClientSession): void {
  const aggregate = { type: 'group', id: 'g' };
  const data = { groupId: 'g', version: 2 };
  void publisher.publish(session, { type: 'GroupDeleted', version: 1, aggregate, data });
  // @ts-expect-error a field is missing
  void publisher.publish(session, { type: 'GroupDeleted', version: 1, aggregate, data: { groupId: 'g' } });
  // @ts-expect-error a field of another type
  void publisher.publish(session, { type: 'GroupDeleted', version: 1, aggregate, data: { ...data, version: '2' } });
  // @ts-expect-error a field the event does not have
  void publisher.publish(session, { type: 'GroupDeleted', version: 1, aggregate, data: { ...data, name: 'A' } });
  // @ts-expect-error another event's data
  void publisher.publish(session, { type: 'CourseDeleted', version: 1, aggregate, data });
  // @ts-expect-error an event that is not in the registry
  void publisher.publish(session, { type: 'GroupRemoved', version: 1, aggregate, data });
  // @ts-expect-error a version that is not the registry's
  void publisher.publish(session, { type: 'GroupDeleted', version: 2, aggregate, data });
}

describe('event registry', () => {
  it('is checked by the type check of this file', () => expect(producers).toBeTypeOf('function'));
});
