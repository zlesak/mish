// The gateway's `upload` zone (30 r/min, burst 40 per address; infra/nginx) is one for the whole suite: every model
// upload and save of every worker and retry counts into it (#950). A request it refused (429 with Retry-After) stored
// nothing, so it is sent again after that time, a bounded number of times. infra/scripts/smoke.sh checks the limit.
import type { Page } from '@playwright/test';

/**
 * Tries of one request: at Retry-After 2 s it waits 38 s at most. The bound is per request, not for a helper that sends
 * several (createModelViaApi: up to six in the zone); their waits add up and the test's or hook's timeout ends them.
 */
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
 * createModel and updateModel, not the file uploads and pictures: `route.fetch` sends a multipart body again without
 * the bytes of its files (WebKit: any buffer file or canvas picture; Chromium: a file from disk).
 */
export const MODEL_SAVE_URL = /\/api\/models(\/(?!(uploads|pictures)$)[^/?]+)?$/;

/**
 * The form's saves (JSON) of `page`: the app repeats a refused file upload by itself (useUploads), a refused save it
 * only reports.
 */
export async function waitOutUploadLimit(page: Page): Promise<void> {
  await page.route(MODEL_SAVE_URL, async (route) => {
    if (!['POST', 'PUT'].includes(route.request().method())) return route.fallback();
    await route.fulfill({ response: await withinUploadLimit(() => route.fetch()) });
  });
}
