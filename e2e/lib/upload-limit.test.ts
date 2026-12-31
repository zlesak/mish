import { describe, expect, it } from 'vitest';
import { UPLOAD_TRIES, withinUploadLimit } from './upload-limit';

const answer = (status: number, retryAfter?: string) => ({
  status: () => status,
  headers: (): Record<string, string> => (retryAfter ? { 'retry-after': retryAfter } : {}),
});

function gateway(...statuses: number[]) {
  const waited: number[] = [];
  let sent = 0;
  const send = async () => answer(statuses[Math.min(sent++, statuses.length - 1)]!, '2');
  const wait = async (ms: number) => void waited.push(ms);
  return { send, wait, waited, sent: () => sent };
}

describe('withinUploadLimit', () => {
  it('sends a refused request again after the time the answer says', async () => {
    const zone = gateway(429, 429, 202);
    expect((await withinUploadLimit(zone.send, zone.wait)).status()).toBe(202);
    expect(zone.waited).toEqual([2000, 2000]);
  });

  it('gives the refusal back after a bounded number of tries', async () => {
    const zone = gateway(429);
    expect((await withinUploadLimit(zone.send, zone.wait)).status()).toBe(429);
    expect(zone.sent()).toBe(UPLOAD_TRIES);
  });

  it('repeats no other answer', async () => {
    const zone = gateway(422);
    expect((await withinUploadLimit(zone.send, zone.wait)).status()).toBe(422);
    expect(zone.sent()).toBe(1);
    expect(zone.waited).toEqual([]);
  });
});
