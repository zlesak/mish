// #992 (NAV-021): on a computer the content of every page begins at the logo and ends at the account button. The edges
// are those of what is painted (text, controls, pictures, lines and fills), so a column narrower than its box counts.
// The scene of a model, the landing page and the pages of an attempt have their own rules and specs.
import { expect, test, type Page } from '@playwright/test';
import { useSession } from '../lib/session';

const ROUTES = [
  '/dashboard',
  '/chapters',
  '/chapters/new',
  '/models',
  '/models/new',
  '/quizzes',
  '/quizzes/new',
  '/quizzes/results',
  '/courses',
  '/courses/groups',
  '/profile',
  '/info',
  '/help',
  '/help/chapter-create',
];

/** How far the painted content is from the header's edges, in whole px: left, right. */
const offsets = (page: Page) =>
  page.evaluate(() => {
    const header = [...document.querySelectorAll('header a, header button')]
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.width > 2 && r.top >= 0 && r.top < 100);
    const boxes: DOMRect[] = [];
    for (const el of document.querySelectorAll('main *')) {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      // What is there for a screen reader or a form only, and the insides of an icon.
      if (el.closest('[aria-hidden="true"]') || (el.tagName !== 'svg' && el.closest('svg'))) continue;
      const style = getComputedStyle(el);
      if (style.clipPath !== 'none') continue;
      if (
        /^(IMG|svg|CANVAS|INPUT|SELECT|TEXTAREA|BUTTON|TABLE|HR)$/.test(el.tagName) ||
        style.borderTopWidth !== '0px' ||
        style.borderBottomWidth !== '0px' ||
        style.backgroundColor !== 'rgba(0, 0, 0, 0)'
      )
        boxes.push(el.getBoundingClientRect());
      for (const node of el.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        boxes.push(...range.getClientRects());
      }
    }
    const shown = boxes.filter((r) => r.width > 2 && r.height > 2 && r.right > 0);
    return [
      Math.round(Math.min(...shown.map((r) => r.left)) - Math.min(...header.map((r) => r.left))),
      Math.round(Math.max(...shown.map((r) => r.right)) - Math.max(...header.map((r) => r.right))),
    ];
  });

test('#992: the content of every page lines up with the header', async ({ page, context }) => {
  test.slow();
  await useSession(context, 'alice');
  for (const route of ROUTES) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(route);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      // Polled: the content of a page arrives after its heading.
      await expect.poll(() => offsets(page), { message: `${route} at ${width} px` }).toEqual([0, 0]);
    }
  }
});
