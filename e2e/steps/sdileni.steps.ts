// Steps of features/kapitoly-sdileni.feature (ADR 0010, #393; CRS-034…038): alice's chapter and group and dana's course
// are made through the API (lib/courses.ts) and deleted afterwards; alice shares and stops sharing in the real UI (the
// "Spolupracovníci" panel of the chapter), bart reads in the real UI. Texts by "<namespace>:<key>" of the cs catalogs.
import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';
import { apiAs } from '../lib/api';
import {
  chapterToShare,
  cleanUpCourseScenario,
  deleteCourseViaApi,
  lostThroughCourse,
  shareIntoCourse,
  type CourseScenario,
} from '../lib/courses';
import { signInViaApi, studentId } from '../lib/groups';
import type { TestUser } from '../lib/keycloak';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

interface Fixture {
  run: string;
  alice: APIRequestContext;
  dana: APIRequestContext;
  bart: APIRequestContext;
  data?: CourseScenario;
  danaCourse?: { id: string; name: string };
}

const test = base.extend<{ sharing: Fixture }>({
  sharing: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies by destructuring
    async ({}, use) => {
      const fixture: Fixture = {
        run: randomUUID().slice(0, 8),
        alice: await apiAs('alice'),
        dana: await apiAs('dana'),
        bart: await apiAs('bart'),
      };
      try {
        await signInViaApi(fixture.bart); // known to the API before a grant names him (R61)
        await use(fixture);
      } finally {
        if (fixture.danaCourse) await deleteCourseViaApi(fixture.dana, fixture.danaCourse.id).catch(() => undefined);
        if (fixture.data) await cleanUpCourseScenario(fixture.alice, fixture.data);
        await Promise.all([fixture.alice.dispose(), fixture.dana.dispose(), fixture.bart.dispose()]);
      }
    },
    { timeout: 120_000 },
  ],
});
export { test };

const { Given, When, Then } = createBdd(test);
const t = (ref: string) => catalogText(ref);
const chapterOf = (fixture: Fixture) => {
  const chapter = fixture.data?.chapters[0];
  if (!chapter) throw new Error('the scenario has no chapter: its Given step makes one');
  return chapter;
};
const courseOf = (fixture: Fixture) => {
  if (!fixture.danaCourse) throw new Error('dana has no course yet');
  return fixture.danaCourse;
};

async function switchTo(context: BrowserContext, user: TestUser) {
  await context.clearCookies();
  await useSession(context, user);
}
async function open(page: Page, path: string) {
  await page.goto(path);
  await settle(page);
}
const panel = (page: Page) => page.getByRole('region', { name: t('access:collaborators.title') });

Given(
  'učitelka {string} má publikovanou kapitolu, kterou žádný student sám číst nesmí',
  async ({ sharing }, _teacher: string) => {
    sharing.data = await chapterToShare(sharing.alice, sharing.dana, sharing.run);
  },
);

When(
  'učitelka {string} kapitolu v panelu Spolupracovníci nasdílí učitelce {string}',
  async ({ page, context, sharing }, owner: TestUser, teacher: string) => {
    const chapter = chapterOf(sharing);
    await switchTo(context, owner);
    await open(page, `/chapters/${chapter.id}`);
    await expect(panel(page).getByText(t('access:collaborators.empty'))).toBeVisible();
    await panel(page)
      .getByRole('button', { name: t('access:collaborators.add') })
      .click();
    const dialog = page.getByRole('dialog', { name: t('access:collaborators.picker.title') });
    await dialog.getByRole('searchbox').fill(teacher);
    await dialog
      .getByRole('button', { name: new RegExp(teacher, 'i') })
      .first()
      .click();
    await dialog.getByRole('button', { name: t('access:collaborators.picker.pick') }).click();
    await expect(dialog).toHaveCount(0);
    const list = panel(page).getByRole('list', { name: t('access:collaborators.list') });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list).toContainText(t('access:collaborators.right.share'));
  },
);

When(
  'učitelka {string} kapitolu dá do svého kurzu a kurz zpřístupní studentovi {string}',
  async ({ sharing }, _teacher: string, student: string) => {
    const userId = await studentId(sharing.dana, student);
    sharing.danaCourse = await shareIntoCourse(sharing.dana, sharing.bart, userId, chapterOf(sharing).id, sharing.run);
  },
);

Then(
  'student {string} v kurzu učitelky {string} kapitolu čte',
  async ({ page, context, sharing }, user: TestUser, _teacher: string) => {
    const chapter = chapterOf(sharing);
    const course = courseOf(sharing);
    await switchTo(context, user);
    await open(page, `/courses/${course.id}`);
    const list = page.getByRole('list', { name: t('courses:page.chapters') });
    await list.getByRole('link', { name: chapter.name }).click();
    await expect(page).toHaveURL(new RegExp(`/chapters/${chapter.id}\\?.*course=${course.id}`));
    await expect(page.getByRole('heading', { level: 1, name: chapter.name })).toBeVisible();
  },
);

When(
  'učitelka {string} učitelku {string} z panelu Spolupracovníci odebere',
  async ({ page, context, sharing }, owner: TestUser, teacher: string) => {
    const chapter = chapterOf(sharing);
    await switchTo(context, owner);
    await open(page, `/chapters/${chapter.id}`);
    const list = panel(page).getByRole('list', { name: t('access:collaborators.list') });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await list.getByRole('button', { name: new RegExp(teacher, 'i') }).click();
    const confirm = page.getByRole('alertdialog', { name: t('access:collaborators.remove.title') });
    await confirm.getByRole('button', { name: t('access:collaborators.remove.confirm') }).click();
    await expect(panel(page).getByText(t('access:collaborators.empty'))).toBeVisible();
    // The keyboard stays in the panel (#385 pattern): on "Přidat spolupracovníka" once the list is empty.
    await expect(panel(page).getByRole('button', { name: t('access:collaborators.add') })).toBeFocused();
  },
);

Then(
  'student {string} kapitolu ztratí a v kurzu učitelky {string} ji už nevidí',
  async ({ page, context, sharing }, user: TestUser, _teacher: string) => {
    const chapter = chapterOf(sharing);
    const course = courseOf(sharing);
    // R102: the inherited grant of dana's course is withdrawn by the recompute; D7: a 404, never a 403.
    await lostThroughCourse(sharing.bart, chapter.id);
    await switchTo(context, user);
    await open(page, `/courses/${course.id}`);
    // The course had only this chapter: for bart there is nothing left in it (CRS-006, CRS-030).
    await expect(page.getByText(chapter.name)).toHaveCount(0);
  },
);

Then('kapitola v kurzu učitelky {string} zůstala', async ({ sharing }, _teacher: string) => {
  const chapter = chapterOf(sharing);
  const course = courseOf(sharing);
  // R102 (CRS-038): the chapter stays in the course; her grants just no longer reach it (grantingOwnerIds empty).
  const read = await sharing.dana.get(`/api/courses/${course.id}`);
  expect(read.status()).toBe(200);
  const body = (await read.json()) as {
    chapterIds: string[];
    chapters?: { chapterId: string; grantingOwnerIds?: string[] }[];
  };
  expect(body.chapterIds).toContain(chapter.id);
  const entry = body.chapters?.find((c) => c.chapterId === chapter.id);
  if (entry) expect(entry.grantingOwnerIds ?? []).toEqual([]);
});
