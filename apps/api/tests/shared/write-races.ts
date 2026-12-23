// Gates that hold the interleaving of a write and a concurrent change on the real calls, never by timing.
import type { Collection } from 'mongodb';
import { vi } from 'vitest';
import type { DomainEventPublisher } from '@mish/service-kit';

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

/** Runs `change` once, right after the next `get` of `service` returned (the guard's load, or a pre-check read). */
export function afterNextRead(service: { get(id: string): Promise<unknown> }, change: () => Promise<unknown>): void {
  const real = service.get.bind(service);
  vi.spyOn(service, 'get').mockImplementationOnce(async (id: string) => {
    const doc = await real(id);
    await change();
    return doc;
  });
}

/** Counts the calls of `method` on the service's collection and holds the first one before it runs, until opened. */
export function onCollection(
  service: object,
  method: 'updateOne' | 'findOneAndUpdate' | 'findOneAndDelete',
  hold = false,
) {
  const real = (service as { collection: Collection }).collection;
  const reached = gate();
  const release = gate();
  const seen = { calls: 0 };
  vi.spyOn(service as { collection: Collection }, 'collection', 'get').mockReturnValue(
    new Proxy(real, {
      get(target, prop, receiver) {
        if (prop !== method) return Reflect.get(target, prop, receiver) as unknown;
        return async (...args: unknown[]) => {
          seen.calls += 1;
          if (hold && seen.calls === 1) {
            reached.open();
            await release.wait;
          }
          return (target[method] as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    }),
  );
  return { seen, reached: reached.wait, release: release.open };
}

/** Holds the first transaction that publishes `type` open, its writes done and not committed. */
export function holdAfterPublish(publisher: DomainEventPublisher, type: string) {
  const real = publisher.publish.bind(publisher);
  const reached = gate();
  const release = gate();
  let held = false;
  vi.spyOn(publisher, 'publish').mockImplementation(async (session, event) => {
    const result = await real(session, event);
    if (event.type === type && !held) {
      held = true;
      reached.open();
      await release.wait;
    }
    return result;
  });
  return { reached: reached.wait, release: release.open };
}

/** The audit entries in `raw` (a captured log), as `action:outcome`. */
export const audited = (raw: string): string[] =>
  raw
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => l['event.dataset'] === 'mish.audit')
    .map((l) => `${String(l['event.action'])}:${String(l['event.outcome'])}`);

/** The entities of the denied audit entries in `raw`, as `[type, id, name]`. */
export const deniedEntities = (raw: string): unknown[][] =>
  raw
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => l['event.dataset'] === 'mish.audit' && l['event.outcome'] === 'denied')
    .map((l) => [l['mish.entity.type'], l['mish.entity.id'], l['mish.entity.name']]);
