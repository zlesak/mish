// The "Kontrola" panel of the chapter editor with a long list (#867): it starts as a summary, a press shows the whole
// list in groups by kind and a refused save opens it too.
import { expect, test } from '@playwright/test';
import { apiAs } from '../lib/api';
import { deleteChapters, openEditor, seededModels } from '../lib/editor';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

const t = texts.chapters.editor;
let id: string;

/** Six subchapters without a model of their own: six warnings of one kind. */
test.beforeAll(async () => {
  const api = await apiAs('alice');
  try {
    const { main } = await seededModels(api);
    const response = await api.post('/api/chapters', {
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      data: {
        name: `Kontrola spec (e2e) ${Date.now().toString(36)}`,
        mainModelId: main,
        content: {
          blocks: Array.from({ length: 6 }, (_, i) => [
            { id: `h${i}`, type: 'header', data: { text: `Část ${i + 1}`, level: 1 } },
            { id: `p${i}`, type: 'paragraph', data: { text: 'Text části.' } },
          ]).flat(),
        },
      },
    });
    expect(response.status(), await response.text()).toBe(201);
    ({ id } = (await response.json()) as { id: string });
  } finally {
    await api.dispose();
  }
});
test.afterAll(async () => {
  if (id) await deleteChapters([id]);
});
test.beforeEach(async ({ context }) => {
  await useSession(context, 'alice');
});

test(
  'a long check starts as a summary; a press shows it in groups, a refused save opens it',
  { tag: ['@chapters', '@stack', '@cross-browser'] },
  async ({ page }) => {
    await openEditor(page, `/chapters/${id}/edit`);
    const panel = page.getByRole('region', { name: t.check.title, exact: true });
    const toggle = panel.getByRole('button', { name: t.check.list });
    const goTo = panel.getByRole('button', { name: t.check.assign });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(panel.getByText('podkapitola bez modelu 6×', { exact: true })).toBeVisible();
    await expect(goTo).toHaveCount(0);

    await toggle.click();
    const group = panel.getByRole('button', { name: /podkapitola bez modelu 6×/ });
    await expect(group).toHaveAttribute('aria-expanded', 'false');
    await group.click();
    await expect(goTo).toHaveCount(6);
    await toggle.click();
    await expect(goTo).toHaveCount(0);

    // Without a name the save is refused: the list opens and the first error is in it.
    await page.getByRole('textbox', { name: new RegExp(`^${t.basics.name}`) }).fill('');
    await page.getByRole('button', { name: t.actions.saveDraft }).click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.getByRole('listitem').filter({ hasText: t.findings.CHAPTER_TITLE_EMPTY })).toBeVisible();
  },
);
