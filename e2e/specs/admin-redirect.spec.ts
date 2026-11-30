// #28: the old administration centre is gone. Its addresses lead to the chapter listing, and a student has no teacher
// actions anywhere (the buttons do not exist, the API refuses). The route sweep and auth-role-guard,
// student-no-teacher-routes and student-access keep their meaning without the administration (no listed route).
import { expect, test } from '@playwright/test';
import { apiAs } from '../lib/api';
import { readSeed } from '../lib/seed';
import { settle } from '../lib/routes';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

test(
  '/administration and everything under it lead to the chapter listing',
  { tag: ['@shell', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    for (const path of ['/administration', '/administration/models', '/administration/chapters/x/edit']) {
      await page.goto(path);
      await settle(page);
      await expect(page).toHaveURL(/\/chapters$/);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogText('chapters:page.title'));
    }
  },
);

test(
  'a student sees no Vytvořit / Nahrát / Upravit / Smazat anywhere, and the API refuses the actions',
  { tag: ['@shell', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    const teacherActions = [
      catalogText('models:list.upload'),
      catalogText('models:list.edit'),
      catalogText('models:detail.edit'),
      catalogText('models:detail.delete'),
      catalogText('models:detail.publish'),
      catalogText('models:owner.button'),
    ];
    const noTeacherActions = async () => {
      await settle(page);
      for (const name of teacherActions)
        await expect(page.getByRole('button', { name }).or(page.getByRole('link', { name }))).toHaveCount(0);
    };
    await page.goto('/models');
    await noTeacherActions();
    await page.goto(`/models/${readSeed().model}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await noTeacherActions();
    await page.goto('/chapters');
    await settle(page);
    await expect(page.getByRole('button', { name: catalogText('chapters:owner.button') })).toHaveCount(0);

    // The server decides: a student's write is refused, whatever the UI shows.
    const api = await apiAs('bart');
    try {
      expect((await api.post('/api/chapters', { data: { name: 'x', content: { blocks: [] } } })).status()).toBe(403);
      expect((await api.delete('/api/models/neexistuje?version=1')).status()).toBe(403);
      expect((await api.put('/api/chapters/neexistuje/owner', { data: { ownerId: 'x', version: 1 } })).status()).toBe(
        403,
      );
    } finally {
      await api.dispose();
    }
  },
);

// Old system student-no-teacher-routes / navigation-access AUTH-008/016: every teacher page, also the edit pages of
// content he can read, is the 403 page for a student, with its reason, and none of the form is there. (/models/novy
// is also a Czech scenario, features/prihlaseni.feature, in every browser; the sweep only visits these pages.)
test(
  'a student opening a teacher page (create, edit of a model and of a chapter he can read) gets the 403 page',
  { tag: ['@shell', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    const { model, chapter } = readSeed();
    if (!model || !chapter) throw new Error('no seeded model or chapter: run the warm-up project first');
    const formParts = [
      catalogText('models:form.drop.title'),
      catalogText('chapters:editor.actions.delete'),
      catalogText('models:detail.delete'),
    ];
    for (const path of ['/models/novy', `/models/${model}/upravit`, '/chapters/novy', `/chapters/${chapter}/upravit`]) {
      await page.goto(path);
      await settle(page);
      await expect(page.getByRole('heading', { level: 1 }), path).toHaveText(catalogText('shell:forbidden.title'));
      await expect(page.getByText(catalogText('errors:ROLE_REQUIRED')), path).toBeVisible();
      for (const text of formParts) await expect(page.getByText(text), `${path}: ${text}`).toHaveCount(0);
    }
  },
);
