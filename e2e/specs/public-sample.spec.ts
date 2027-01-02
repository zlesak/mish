// CH-077: the administrator's sample chapter, read without an account on a phone, and gone once taken back. The one
// spec that marks a sample on the stack; it takes it back.
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { apiAs, createChapterViaApi, createModelViaApi, deleteChapterViaApi } from '../lib/api';
import { catalogText } from '../lib/texts';

test('a marked chapter is read without an account until it is taken back', { tag: '@stack' }, async ({ page }) => {
  const api = await apiAs('carol');
  const name = `Veřejná ukázka ${randomUUID().slice(0, 8)}`;
  const modelId = await createModelViaApi(api, { name: `Model ukázky ${randomUUID().slice(0, 8)}`, publish: true });
  const draft = await createChapterViaApi(api, { name, modelId });
  const published = await api.post(`/api/chapters/${draft.id}/publish`, {
    data: { version: draft.version, access: { audience: 'all-authenticated' } },
  });
  const chapter = (await published.json()) as { id: string; version: number };
  try {
    const marked = await api.put(`/api/chapters/${chapter.id}/public-sample`, {
      data: { version: chapter.version, rightsConfirmed: true },
    });
    expect(marked.status()).toBe(200);

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/');
    await page.getByRole('link', { name: catalogText('landing:sample.link') }).click();
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(page.getByText(catalogText('chapters:sample.note.text'))).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);

    expect((await api.delete(`/api/chapters/${chapter.id}/public-sample`)).status()).toBe(204);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: catalogText('shell:notFound.title') })).toBeVisible();
  } finally {
    await api.delete(`/api/chapters/${chapter.id}/public-sample`);
    await deleteChapterViaApi(api, chapter);
    await api.dispose();
  }
});
