import type { z } from 'zod';
import type { EventEnvelope } from './events';

/**
 * The mechanism of the typed event contracts (KD-03, docs/events.md). The registry of events is the application's: it
 * declares `interface EventCatalog extends <typeof its registry>` (module augmentation), which types `publish` in every
 * producer, and its consumers read envelopes with `readEvent`.
 */
export interface EventContract<T extends z.ZodType = z.ZodType> {
  /** The version of the schema (not of the aggregate). */
  readonly version: number;
  readonly data: T;
}
export type EventRegistry = Readonly<Record<string, EventContract>>;

/** Filled by the application. Empty (the kit's own build, its tests): `publish` takes any event. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- an interface, so that it can be augmented
export interface EventCatalog {}

export type ReadEvent<R extends EventRegistry, K extends keyof R> = K extends unknown
  ? { readonly type: K; readonly data: z.output<R[K]['data']> }
  : never;

/**
 * An event that does not have the registry's shape. No retry can mend it, so the relay dead-letters it at once. The
 * message names the type, the event id and where the issues are, never a value: the data may hold personal data.
 */
export class MalformedEventError extends Error {
  constructor(
    readonly eventType: string,
    readonly eventId: string,
    readonly paths: readonly string[],
  ) {
    super(`${eventType} ${eventId}: malformed event at ${paths.join(', ')}`);
    this.name = 'MalformedEventError';
  }
}

/** The data of an event of one of `types`, checked against the registry; anything else is a MalformedEventError. */
export function readEvent<R extends EventRegistry, K extends keyof R & string>(
  registry: R,
  types: readonly K[],
  event: EventEnvelope,
): ReadEvent<R, K> {
  const refuse = (paths: readonly string[]) => new MalformedEventError(event.type, event.eventId, paths);
  const type = types.find((t) => t === event.type);
  const contract = type === undefined ? undefined : registry[type];
  if (contract === undefined) throw refuse(['type']);
  if (event.version !== contract.version) throw refuse(['version']);
  const parsed = contract.data.safeParse(event.data);
  if (!parsed.success) throw refuse(parsed.error.issues.map((i) => ['data', ...i.path].join('.')));
  return { type, data: parsed.data } as ReadEvent<R, K>;
}
