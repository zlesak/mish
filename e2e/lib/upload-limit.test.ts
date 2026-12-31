import { describe, expect, it } from 'vitest';
import { MODEL_SAVE_URL, UPLOAD_TRIES, withinUploadLimit } from './upload-limit';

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

describe('MODEL_SAVE_URL', () => {
  const id = '6b355becd40fe233f32c3b0c';
  const matches = (path: string) => MODEL_SAVE_URL.test(`https://localhost:9543${path}`);

  it('matches the JSON saves of a model', () => {
    for (const path of ['/api/models', `/api/models/${id}`]) expect(matches(path), path).toBe(true);
  });

  it('leaves the multipart uploads and every other model path alone', () => {
    for (const path of [
      '/api/models/uploads',
      '/api/models/pictures',
      '/api/models?page=1',
      '/api/models/batch?ids=a',
      `/api/models/${id}?include=files`,
      `/api/models/${id}/files/${id}`,
      `/api/models/${id}/impact`,
      `/api/models/${id}/owner`,
      `/api/models/${id}/pictures/${id}`,
      `/api/models/${id}/publish`,
      `/api/models/${id}/summary`,
      `/api/models/${id}/unpublish`,
      `/api/models/${id}/usage`,
    ])
      expect(matches(path), path).toBe(false);
  });
});
