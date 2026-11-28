import type { ShellEventBus, ShellEventListener, ShellEventName, ShellEvents } from '@mish/mf-config/contract';

/**
 * The small typed event bus between remotes (MF-02). The shell creates one and passes it to every remote in its
 * props, so it needs no shared module of its own. A failing listener is reported and does not stop the others.
 */
export function createEventBus(): ShellEventBus {
  const listeners = new Map<ShellEventName, Set<(payload: never) => void>>();
  return {
    emit<E extends ShellEventName>(event: E, payload: ShellEvents[E]) {
      for (const listener of [...(listeners.get(event) ?? [])]) {
        try {
          (listener as ShellEventListener<E>)(payload);
        } catch (error) {
          console.error(`listener of ${event} failed`, error);
        }
      }
    },
    on<E extends ShellEventName>(event: E, listener: ShellEventListener<E>) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener as (payload: never) => void);
      listeners.set(event, set);
      return () => {
        set.delete(listener as (payload: never) => void);
      };
    },
  };
}
