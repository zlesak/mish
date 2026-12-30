// #251: a texture question shows the question's own texture (the one its areas belong to) from the first frame, in
// the attempt and in the result, and draws the selection and the correct area on it – the model never switches to the
// main texture, so it cannot flicker between the two or mix them. Proven on the network: the main texture's file is
// never downloaded by the player, the areas texture is. The legend under the scene says how the selection and the
// correct area (only once R47 allows it) look.
import { expect, test, type Page } from '@playwright/test';
import { apiAs } from '../lib/api';
import {
  attemptPath,
  pressStart,
  createQuizViaApi,
  questionCard,
  showCorrectAnswersViaApi,
  type QuizFixture,
} from '../lib/quiz-player-fixture';
import { catalogText, texts } from '../lib/release';
import { areaHighlights, modelRendered } from '../lib/scene';
import { useSession } from '../lib/session';

const p = texts['quiz-player'].player;
const r = texts['quiz-player'].result;
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, String(v)), template);
const TEXTURE_QUESTION = 'Označte na modelu severní pól.';

interface ModelFiles {
  mainTexture?: { textureFileId?: string } | null;
  otherTextures?: { name?: string; textureFileId?: string }[];
}

/** A quiz of alice with the texture question and shown answers, and the file ids of the seeded model's textures. */
async function fixture(): Promise<{ quiz: QuizFixture; mainFile: string; areasFile: string }> {
  const api = await apiAs('alice');
  try {
    const quiz = await createQuizViaApi(api, { texture: true, timeLimit: 0 });
    await showCorrectAnswersViaApi(api, quiz);
    const model = (await (await api.get(`/api/models/${quiz.modelId}`)).json()) as ModelFiles;
    const mainFile = model.mainTexture?.textureFileId;
    const areasFile = model.otherTextures?.find((t) => t.name === 'Oblasti')?.textureFileId;
    if (!mainFile || !areasFile) throw new Error('the seeded model lacks its textures');
    return { quiz, mainFile, areasFile };
  } finally {
    await api.dispose();
  }
}

/** Paths of the model files the page downloads. */
function fileRequests(page: Page, modelId: string): string[] {
  const paths: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith(`/api/models/${modelId}/files/`)) paths.push(pathname);
  });
  return paths;
}

const stepButton = (page: Page, n: number) =>
  page.getByRole('navigation', { name: p.nav.label }).getByRole('button', { name: new RegExp(`^Otázka ${n},`) });

test(
  '#251: attempt and result show the question texture only; selection and correct area drawn on it and explained',
  { tag: ['@quizzes', '@stack'] },
  async ({ page, context }) => {
    test.setTimeout(180_000);
    const { quiz, mainFile, areasFile } = await fixture();
    await useSession(context, 'bart');
    const files = fileRequests(page, quiz.modelId!);
    await page.goto(attemptPath(quiz));
    await pressStart(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(quiz.name);

    // Attempt: the model with the areas texture; choosing a letter draws the selection on it.
    await stepButton(page, 6).click();
    const card = questionCard(page, TEXTURE_QUESTION);
    // The model stands beside the question's card (#613), in the page's stage.
    const scene = page.getByRole('region', { name: p.texture.scene });
    await modelRendered(page);
    await card.getByRole('radio', { name: fill(p.texture.letter, { letter: 'B' }) }).check();
    await expect.poll(() => areaHighlights(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    await expect(scene.getByText(catalogText('viewer:areas.legendSelected'))).toBeVisible();
    // #668: a short text keeps its button on its line, there is room for both.
    const row = scene.locator('[data-selection-row]');
    const said = (await row.getByRole('status').boundingBox())!;
    const focus = (await row.getByRole('button').first().boundingBox())!;
    expect(focus.x).toBeGreaterThanOrEqual(said.x + said.width);
    expect(focus.y).toBeLessThan(said.y + said.height);
    // #286: a quiz never offers the area callouts (they would name the areas the student has to find).
    await expect(scene.getByRole('button', { name: catalogText('viewer:callouts.toggle') })).toHaveCount(0);
    await expect(page.getByTestId('area-callouts')).toHaveCount(0);
    await expect(card.getByText(p.save.saved, { exact: true })).toBeVisible();

    // Result with the answers allowed (R47): selection and correct-area outline, both in words.
    await page.getByRole('button', { name: p.nav.summary, exact: true }).click();
    await page.getByRole('button', { name: p.submit.confirm }).click();
    await expect(page).toHaveURL(/\/quizzes\/results\/[^/]+$/);
    const highlightsBefore = await areaHighlights(page);
    await page
      .getByRole('button', { name: fill(r.stepIncorrect, { n: 6 }) })
      .or(page.getByRole('button', { name: fill(r.stepCorrect, { n: 6 }) }))
      .click();
    await modelRendered(page, 1);
    // #877: the own answer is the letter with the name of its area.
    await expect(page.getByRole('article').getByRole('definition').first()).toHaveText(
      new RegExp(`^${fill(r.areaBeforeName, { letter: 'B' })} (?!${r.areaUnnamed.split(': ')[1]!})\\S`),
    );
    const note = page.getByTestId('correct-area');
    await expect(note).toContainText(catalogText('viewer:areas.legendCorrect'));
    await expect(page.getByText(catalogText('viewer:areas.legendSelected'))).toBeVisible();
    await expect.poll(() => areaHighlights(page), { timeout: 15_000 }).toBeGreaterThan(highlightsBefore);
    await page.waitForLoadState('networkidle');

    expect(files.some((path) => path.endsWith(`/files/${areasFile}`))).toBe(true);
    expect(files.filter((path) => path.endsWith(`/files/${mainFile}`))).toEqual([]);
  },
);

test(
  '#613: narrow, the model is still drawn on the next question on the same model after a pick',
  { tag: ['@quizzes', '@stack'] },
  async ({ page, context }) => {
    test.setTimeout(180_000);
    const api = await apiAs('alice');
    const quiz = await createQuizViaApi(api, { timeLimit: 0, secondTexture: true }).finally(() => api.dispose());
    await useSession(context, 'bart');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(attemptPath(quiz));
    await pressStart(page);
    const scene = page.getByRole('region', { name: p.texture.scene });
    const canvas = scene.locator('canvas');
    for (const [width, height, letter] of [
      [390, 844, 'B'],
      [768, 1024, 'C'],
    ] as const) {
      await page.setViewportSize({ width, height });
      await stepButton(page, 6).click();
      await modelRendered(page);
      await questionCard(page, TEXTURE_QUESTION)
        .getByRole('radio', { name: fill(p.texture.letter, { letter }) })
        .check();
      await page.getByRole('button', { name: p.nav.next, exact: true }).click();
      await expect(questionCard(page, 'Označte severní pól znovu.')).toBeVisible();
      await expect.poll(async () => (await canvas.boundingBox())?.height ?? 0).toBeGreaterThan(80);
    }
  },
);
