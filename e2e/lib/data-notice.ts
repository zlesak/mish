// The notice about the data on learning (AN-070) stands on the overview at a first sign-in, and the offer of the tour
// waits for it. A test's browser is new every time, so the shared sign-ins (keycloak.ts, session.ts) put it away here,
// once for every user; specs/data-notice.spec.ts asks for it.
import type { BrowserContext } from '@playwright/test';

export async function putDataNoticeAway(context: BrowserContext): Promise<void> {
  // The key carries the user's id (apps/shell/src/dataNotice/state.ts): answered as put away whoever signs in.
  await context.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      return key.startsWith('mish.data-notice.') ? '1' : read.call(this, key);
    };
  });
}
