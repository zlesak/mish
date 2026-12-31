// The gateway's `upload` zone (30 r/min, burst 40 per address; infra/nginx) is one for the whole suite: every model
// upload and save of every worker and retry counts into it (#950). A request it refused (429 with Retry-After) stored
// nothing, so it is sent again after that time, a bounded number of times. infra/scripts/smoke.sh checks the limit.
import type { Page } from '@playwright/test';

/** Tries of one request: at Retry-After 2 s it waits 40 s at most, inside the 60 s of a hook or a save. */
export const UPLOAD_TRIES = 20;

interface Answer {
  status(): number;
  headers(): Record<string, string>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The answer of `send`, sent again while it is 429; the last 429 when the zone stays empty. */
export async function withinUploadLimit<T extends Answer>(send: () => Promise<T>, wait = sleep): Promise<T> {
  let answer = await send();
  for (let tried = 1; tried < UPLOAD_TRIES && answer.status() === 429; tried++) {
    await wait((Number(answer.headers()['retry-after']) || 2) * 1000);
    answer = await send();
  }
  return answer;
}

/**
 * The form's saves (createModel, updateModel) of `page`: the app repeats a refused file upload by itself
 * (useUploads), a refused save it only reports.
 */
export async function waitOutUploadLimit(page: Page): Promise<void> {
  await page.route(/\/api\/models(\/[^/?]+)?$/, async (route) => {
    if (!['POST', 'PUT'].includes(route.request().method())) return route.fallback();
    await route.fulfill({ response: await withinUploadLimit(() => route.fetch()) });
  });
}
