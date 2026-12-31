// #960: the timer of one request, on a fake clock.
import { EventEmitter } from 'node:events';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { limitRequests, suspendRequestLimit } from '../../src/shared/request-limit';

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => void vi.useRealTimers());

/** A request whose body is still coming, under a limit of 300 s. */
function arrived() {
  const socket = { destroyed: false, destroy: vi.fn() };
  const request = Object.assign(new EventEmitter(), { complete: false, socket }) as unknown as IncomingMessage;
  const server = Object.assign(new EventEmitter(), { requestTimeout: 300_000 }) as unknown as Server;
  limitRequests(server)(request, { socket: null } as ServerResponse, () => undefined);
  return { request, socket };
}

describe('the limit of a request', () => {
  it('a request that closed leaves no timer', () => {
    const { request } = arrived();
    request.emit('close');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('put back after the connection closed, it arms no timer', () => {
    const { request, socket } = arrived();
    const restore = suspendRequestLimit(request);
    socket.destroyed = true;
    request.emit('close');
    restore();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('put back, only the rest of it is left', () => {
    const { request, socket } = arrived();
    vi.advanceTimersByTime(100_000);
    const restore = suspendRequestLimit(request);
    vi.advanceTimersByTime(50_000);
    restore();
    vi.advanceTimersByTime(149_999);
    expect(socket.destroy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(socket.destroy).toHaveBeenCalledOnce();
  });

  it('put back after it has passed, the rest of the body still gets 30 s', () => {
    const { request, socket } = arrived();
    const restore = suspendRequestLimit(request);
    vi.advanceTimersByTime(400_000);
    restore();
    vi.advanceTimersByTime(29_999);
    expect(socket.destroy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(socket.destroy).toHaveBeenCalledOnce();
  });
});
