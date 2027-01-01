// The quiz editor in the e2e suite (M3-8: #90; board KvizEditor): opening it, the cs texts of its screens, and the
// few controls that need care (the React Aria selects, the model picker). Shared by features/kvizy-tvorba.feature
// (steps/kvizy-tvorba.steps.ts) and specs/quiz-editor.spec.ts.
import { expect, type Locator, type Page } from '@playwright/test';
import { settle } from './routes';
import { texts } from './texts';

export const t = texts['quiz-editor'];

/** A catalogue text with its ICU placeholders filled (`Možnost {n, number}` + `{ n: 2 }`). */
export const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)(?:,[^}]*)?\}/g, (_, name: string) => String(values[name] ?? ''));

/** A catalogue text as a regular expression that matches it literally from the start. */
export const startsWith = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

export const nameField = (page: Page) => page.getByRole('textbox', { name: startsWith(t.basics.name) });
export const descriptionField = (page: Page) => page.getByRole('textbox', { name: startsWith(t.basics.description) });

/** The card of question `n` (from 1). */
export const card = (page: Page, n: number) =>
  page.getByRole('region', { name: new RegExp(`^${fill(t.card.label, { n })}(?!\\d)`) });

/** Opens the editor at `path` and waits until the form is on screen (its chunk is lazy). */
export async function openQuizEditor(page: Page, path: string, heading: string): Promise<void> {
  await page.goto(path);
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  await expect(nameField(page)).toBeVisible({ timeout: 30_000 });
}

/** Chooses `option` in the native select whose label matches `label`. */
export async function choose(
  _page: Page,
  label: string | RegExp,
  option: string,
  scope: Page | Locator = _page,
): Promise<void> {
  await scope.getByRole('combobox', { name: label }).selectOption({ label: option });
}

/** Chooses the correct area of a texture question in the list of its card. */
export async function chooseCorrectArea(scope: Locator, area: string): Promise<void> {
  await scope.getByRole('listbox', { name: t.texture.area }).getByRole('option', { name: area, exact: true }).click();
}

/** Adds a question of the type with that name (the select and the button of the panel under the cards). */
export async function addQuestion(page: Page, type: string): Promise<void> {
  await choose(page, new RegExp(t.questions.add.type), type);
  await page.getByRole('button', { name: t.questions.add.button }).click();
}

/** Chooses a published model in the picker opened from `scope` (a question card). */
export async function pickModel(page: Page, scope: Locator, model: string): Promise<void> {
  await scope.getByRole('button', { name: t.texture.choose }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox', { name: t.picker.search }).fill(model.slice(0, 12));
  await dialog.getByRole('button', { name: model, exact: true }).click();
  await dialog.getByRole('button', { name: t.picker.confirm }).click();
  await expect(dialog).toBeHidden();
}

/** Chooses the quiz's chapter in its choice: found by name, confirmed. */
export async function pickChapter(page: Page, chapter: string): Promise<void> {
  await page.getByRole('button', { name: startsWith(t.basics.chapter) }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox', { name: t.chapterPicker.search }).fill(chapter);
  await dialog.getByRole('button', { name: chapter, exact: true }).click();
  await dialog.getByRole('button', { name: t.chapterPicker.confirm }).click();
  await expect(dialog).toBeHidden();
}

/** Requests that write a quiz (create, update, publish) since the editor opened: "nothing was sent". */
export function watchQuizWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (['POST', 'PUT', 'DELETE'].includes(request.method()) && pathname.startsWith('/api/quizzes'))
      writes.push(`${request.method()} ${pathname}`);
  });
  return writes;
}

/** "Ukázat model" in the menu of a question's model (CH-061). */
export async function showScene(page: Page): Promise<void> {
  const options = t.texture.optionsOf.replace('{name}', '').replace('{n}', '\\d+');
  await page
    .getByRole('button', { name: new RegExp(`${options}$`) })
    .first()
    .click();
  await page.getByRole('menuitem', { name: t.texture.showScene, exact: true }).click();
}
