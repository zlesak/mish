import { MongoNetworkError } from 'mongodb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OutageLog } from '../../src/logging/outage';
import { captureLogger } from '../../src/testing';

describe('OutageLog (#737)', () => {
  afterEach(() => vi.useRealTimers());

  it('says an outage when it begins, now and then, and when it ends; never with a stack', () => {
    vi.useFakeTimers();
    const logs = captureLogger();
    const outage = new OutageLog(logs.logger, 'mish.queue', 60_000);
    outage.succeeded();
    for (let second = 0; second < 150; second += 3) {
      outage.failed(new MongoNetworkError('refused'), 'queue poll failed');
      vi.advanceTimersByTime(3_000);
    }
    outage.succeeded();
    outage.succeeded();
    expect(logs.lines().map((l) => l['event.action'])).toEqual([
      'database-outage-start',
      'database-outage',
      'database-outage',
      'database-outage-end',
    ]);
    expect(logs.lines().some((l) => JSON.stringify(l).includes('"stack'))).toBe(false);
    expect(logs.lines().at(-1)?.['mish.outage.seconds']).toBe(150);
  });

  it('keeps every other error, with its stack', () => {
    const logs = captureLogger();
    const outage = new OutageLog(logs.logger, 'mish.outbox');
    outage.failed(new TypeError('a bug'), 'outbox relay poll failed');
    outage.failed(new TypeError('a bug'), 'outbox relay poll failed');
    expect(logs.lines()).toHaveLength(2);
    expect(JSON.stringify(logs.lines()[0])).toContain('outage.test.ts');
  });
});
