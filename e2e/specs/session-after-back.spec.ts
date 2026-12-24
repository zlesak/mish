// #792: after Back or Forward from another site the page shows the reader signed in again. The session comes from
// Keycloak through a hidden frame, and WebKit filled that frame from the history entry instead of from its address.
import { expect, test } from '@playwright/test';
import { expectSignedIn, useSession } from '../lib/session';

/** Any document outside the application: the page is left for good and loaded anew on the way back. */
const OUTSIDE = 'data:text/html,<title>outside</title>';

test.describe('#792: the sign-in after leaving for another site', () => {
  test(
    'is still there after Back and Forward',
    { tag: ['@auth', '@stack', '@cross-browser'] },
    async ({ context, page }) => {
      await useSession(context, 'alice');
      // What a page without its session says, and the sign-in of the whole page a protected page would fall back to.
      const lost: string[] = [];
      page.on('console', (message) => {
        if (message.text().includes('no session restored')) lost.push(message.text());
      });
      page.on('request', (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame() && request.url().includes('/auth?'))
          lost.push('the page left for Keycloak');
      });
      const shows = async (path: string) => {
        await expect(page).toHaveURL(new RegExp(`${path}$`));
        await expectSignedIn(page, 'alice');
        expect(lost, `on ${path}`).toEqual([]);
      };
      const open = async (path: string) => {
        await page.goto(path);
        await shows(path);
      };

      await open('/chapters');
      await open('/quizzes');
      for (let round = 0; round < 3; round++) {
        await page.goto(OUTSIDE);
        await page.goBack();
        await shows('/quizzes');
      }
      // Over two entries, each a document of its own, and forward again.
      await page.goto(OUTSIDE);
      await page.goBack();
      await shows('/quizzes');
      await page.goBack();
      await shows('/chapters');
      await page.goForward();
      await shows('/quizzes');
    },
  );
});
