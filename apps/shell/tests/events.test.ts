import { describe, expect, it, vi } from 'vitest';
import { createEventBus } from '../src/events';

describe('shell event bus', () => {
  it('delivers an event to its listeners until they unsubscribe', () => {
    const bus = createEventBus();
    const listener = vi.fn();
    const off = bus.on('content:changed', listener);
    bus.emit('content:changed', { kind: 'model', id: 'm1' });
    off();
    bus.emit('content:changed', { kind: 'model', id: 'm2' });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ kind: 'model', id: 'm1' });
  });

  it('a failing listener does not stop the others', () => {
    const bus = createEventBus();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const second = vi.fn();
    bus.on('content:changed', () => {
      throw new Error('boom');
    });
    bus.on('content:changed', second);
    bus.emit('content:changed', { kind: 'chapter', id: 'c1' });
    expect(second).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});
