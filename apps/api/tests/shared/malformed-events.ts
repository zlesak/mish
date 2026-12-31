import type { ClientSession } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { MalformedEventError, type EventConsumer, type EventEnvelope } from '@mish/service-kit';

// docs/events.md "Vadná událost": a consumer refuses an event outside the registry's shape instead of ignoring it,
// before it touches anything (so no database here: any access of a dependency fails the test with another error).

export const untouchable = new Proxy(
  {},
  {
    get: () => {
      throw new Error('a dependency was used on a malformed event');
    },
  },
) as never;

const SECRET = 'Jana Nováková';
const envelope = (type: string, data: unknown, version = 1): EventEnvelope => ({
  eventId: 'e-1',
  type,
  version,
  occurredAt: new Date(),
  correlationId: 'c',
  aggregate: { type: 'x', id: 'x' },
  data,
});
const refusal = async (consumer: EventConsumer, event: EventEnvelope): Promise<MalformedEventError> => {
  const error = await consumer.handle(event, {} as ClientSession).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `${consumer.name} ${event.type}`).toBeInstanceOf(MalformedEventError);
  return error as MalformedEventError;
};

export function refusesMalformedEvents(consumers: readonly EventConsumer[]): void {
  describe('a malformed event is refused', () => {
    for (const consumer of consumers)
      it(consumer.name, async () => {
        for (const type of consumer.types) {
          for (const data of [null, {}, { name: SECRET }]) {
            const error = await refusal(consumer, envelope(type, data));
            expect(error.message).toContain(type);
            expect(error.message).toContain('e-1');
            expect(error.message).not.toContain(SECRET);
            expect(error.paths.length).toBeGreaterThan(0);
          }
          expect((await refusal(consumer, envelope(type, {}, 2))).paths).toEqual(['version']);
        }
      });
  });
}
