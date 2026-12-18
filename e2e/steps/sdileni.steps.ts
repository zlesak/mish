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
  /** The chapter's name after dana's save (#394). */
  renamed?: string;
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
    // A new collaborator starts with "Sdílet" (#394: the owner sees the right as a select in the row).
    await expect(list).toContainText(t('access:collaborators.right.option.share'));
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
    await list
      .getByRole('button', { name: new RegExp(teacher, 'i') })
      .filter({ hasText: t('access:collaborators.remove.button') })
      .click();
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

// ---------------------------------------------------------------- ADR 0010 step 2 (#394): the co-author (`edit`)

/** The chapter as the API sends it to `api` (its version and name for the next save). */
async function chapterAs(api: APIRequestContext, id: string) {
  const read = await api.get(`/api/chapters/${id}`);
  expect(read.status()).toBe(200);
  return (await read.json()) as Record<string, unknown> & { version: number; name: string };
}
/** updateChapter with the chapter's own fields and a new name, as `api`. */
async function saveAs(api: APIRequestContext, id: string, name: string) {
  const current = await chapterAs(api, id);
  return api.put(`/api/chapters/${id}`, {
    data: {
      name,
      description: current['description'] ?? null,
      content: current['content'],
      mainModelId: current['mainModelId'],
      subchapterModels: current['subchapterModels'] ?? [],
      version: current.version,
    },
  });
}

When(
  'učitelka {string} učitelce {string} v panelu Spolupracovníci změní právo na Upravovat',
  async ({ page, context, sharing }, owner: TestUser, teacher: string) => {
    const chapter = chapterOf(sharing);
    await switchTo(context, owner);
    await open(page, `/chapters/${chapter.id}`);
    const list = panel(page).getByRole('list', { name: t('access:collaborators.list') });
    const right = list
      .getByRole('button', { name: new RegExp(teacher, 'i') })
      .filter({ hasNotText: t('access:collaborators.remove.button') });
    await right.click();
    await page.getByRole('option', { name: t('access:collaborators.right.option.edit') }).click();
    await expect(right).toContainText(t('access:collaborators.right.option.edit'));
    // The select keeps the keyboard (the row is not rebuilt).
    await expect(right).toBeFocused();
  },
);

When('učitelka {string} kapitolu v editoru přejmenuje a uloží', async ({ page, context, sharing }, user: TestUser) => {
  const chapter = chapterOf(sharing);
  await switchTo(context, user);
  await open(page, `/chapters/${chapter.id}`);
  // A co-author gets "Upravit" (R106), not "Zpřístupnění" (O4).
  await expect(page.getByRole('region', { name: t('access:title') })).toHaveCount(0);
  await page.getByRole('link', { name: t('chapters:reader.edit'), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/chapters/${chapter.id}/edit`));
  sharing.renamed = `${chapter.name} – upravila Dana`;
  const name = page.getByRole('textbox', { name: t('chapters:editor.basics.name') });
  await name.fill(sharing.renamed);
  // "Uložit a publikovat" on a published chapter only saves it: it stays published (O1), nothing is published anew.
  await page.getByRole('button', { name: t('chapters:editor.actions.savePublished'), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/chapters/${chapter.id}$`));
  await expect(page.getByRole('heading', { level: 1, name: sharing.renamed })).toBeVisible();
});

When('učitelka {string} kapitolu uloží znovu', async ({ sharing }, _teacher: string) => {
  const chapter = chapterOf(sharing);
  const res = await saveAs(sharing.alice, chapter.id, chapter.name);
  expect(res.status()).toBe(200);
});

Then(
  'učitelka {string} v historii verzí vidí, že jednu verzi uložila {string}',
  async ({ page, context, sharing }, user: TestUser, who: string) => {
    const chapter = chapterOf(sharing);
    await switchTo(context, user);
    await open(page, `/chapters/${chapter.id}/edit`);
    await page.getByRole('button', { name: t('chapters:editor.actions.history'), exact: true }).click();
    const dialog = page.getByRole('dialog', { name: t('chapters:editor.history.title') });
    const list = dialog.getByRole('list', { name: t('chapters:editor.history.list') });
    // "Verze {version} · {when} · Uložil(a): {who}": the name, never an id (O3).
    const savedBy = (t('chapters:editor.history.item').split(' · ').at(-1) ?? '').replace('{who}', who);
    await expect(list.getByRole('listitem').filter({ hasText: sharing.renamed ?? '' })).toContainText(savedBy);
    await dialog.getByRole('button', { name: t('chapters:editor.history.close'), exact: true }).click();
  },
);

Then('učitelka {string} kapitolu nesmí publikovat ani smazat', async ({ page, sharing }, _teacher: string) => {
  const chapter = chapterOf(sharing);
  // O1 in the UI: the co-author's editor of this published chapter has "Uložit a publikovat" (it saves the content and
  // the chapter stays published) and "Historie verzí", but neither "Smazat kapitolu" nor a plain "Publikovat" (names
  // matched exactly: "Publikovat" is a substring of "Uložit a publikovat"). The API refuses unpublish and delete.
  const button = (key: string) => page.getByRole('button', { name: t(`chapters:${key}`), exact: true });
  await expect(button('editor.actions.savePublished')).toBeVisible();
  await expect(button('editor.actions.history')).toBeVisible();
  await expect(button('editor.actions.delete')).toHaveCount(0);
  await expect(button('editor.actions.publish')).toHaveCount(0);
  const { version } = await chapterAs(sharing.dana, chapter.id);
  const unpublish = await sharing.dana.post(`/api/chapters/${chapter.id}/unpublish`, { data: { version } });
  expect(unpublish.status()).toBe(403);
  const remove = await sharing.dana.delete(`/api/chapters/${chapter.id}?version=${version}`);
  expect(remove.status()).toBe(403);
});

When('učitelka {string} učitelce {string} právo odebere', async ({ sharing }, _owner: string, teacher: string) => {
  const chapter = chapterOf(sharing);
  const collaborators = await sharing.alice.get(`/api/chapters/${chapter.id}/collaborators`);
  const { elements } = (await collaborators.json()) as { elements: { userId: string; login: string | null }[] };
  const entry = elements.find((c) => c.login === teacher);
  if (!entry) throw new Error(`${teacher} is not a collaborator`);
  const res = await sharing.alice.delete(`/api/chapters/${chapter.id}/collaborators/${entry.userId}`);
  expect(res.status()).toBe(204);
});

Then('učitelka {string} kapitolu už neuloží', async ({ page, sharing }, _teacher: string) => {
  const chapter = chapterOf(sharing);
  // The editor still open from before: the save is refused by the server (CH-046), shown as the save's failure.
  const name = page.getByRole('textbox', { name: t('chapters:editor.basics.name') });
  await name.fill(`${chapter.name} – znovu`);
  await page.getByRole('button', { name: t('chapters:editor.actions.savePublished'), exact: true }).click();
  // #394: the refusal says the right is gone and the typed text stays in the editor (the page does not leave /edit).
  await expect(page.getByText(t('chapters:editor.saveForbidden'))).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/chapters/${chapter.id}/edit`));
  await expect(name).toHaveValue(`${chapter.name} – znovu`);
  const res = await saveAs(sharing.dana, chapter.id, `${chapter.name} – znovu`);
  expect([res.status(), ((await res.json()) as { code?: string }).code]).toEqual([403, 'NOT_PERMITTED']);
});
