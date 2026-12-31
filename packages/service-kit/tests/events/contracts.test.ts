import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MalformedEventError, readEvent } from '../../src/events/contracts';
import type { EventEnvelope } from '../../src/events/events';

const registry = {
  Made: { version: 1, data: z.object({ id: z.string(), tags: z.array(z.string()) }) },
  Gone: { version: 2, data: z.object({ id: z.string() }) },
} as const;
const event = (type: string, version: number, data: unknown): EventEnvelope => ({
  eventId: 'e-7',
  type,
  version,
  occurredAt: new Date(),
  correlationId: 'c',
  aggregate: { type: 'thing', id: 't' },
  data,
});
const failure = (e: EventEnvelope): MalformedEventError => {
  try {
    readEvent(registry, ['Made', 'Gone'], e);
  } catch (error) {
    if (error instanceof MalformedEventError) return error;
  }
  throw new Error('not refused');
};

describe('readEvent', () => {
  it('gives the typed data of the registry; a field it does not know is left out', () => {
    expect(readEvent(registry, ['Made'], event('Made', 1, { id: 'a', tags: [], added: true }))).toEqual({
      type: 'Made',
      data: { id: 'a', tags: [] },
    });
  });

  it('names the type, the event id and the paths of the issues, never a value', () => {
    const error = failure(event('Made', 1, { id: 5, tags: ['ok', { secret: 'Jana' }] }));
    expect(error.paths).toEqual(['data.id', 'data.tags.1']);
    expect(error.message).toBe('Made e-7: malformed event at data.id, data.tags.1');
  });

  it('refuses another version, a type the reader does not take and data that are no object', () => {
    expect(failure(event('Gone', 1, { id: 'a' })).paths).toEqual(['version']);
    expect(failure(event('Other', 1, { id: 'a' })).paths).toEqual(['type']);
    expect(failure(event('Made', 1, null)).paths).toEqual(['data']);
  });
});
