// QZ-095, ASM-099: alice gives bart twice the limit at her quiz; bart reads his own time before the start and counts
// down from it. Each run has its own quiz.
import { expect, test } from '@playwright/test';
import { apiAs, deleteQuizViaApi } from '../lib/api';
import { createQuizViaApi, pressStart } from '../lib/quiz-player-fixture';
import { useSession } from '../lib/session';
import { catalogText, formatText } from '../lib/texts';

test('QZ-095: a student given twice the time sees it as their own and starts with it', async ({ browser }) => {
  // bart is offered by the student search once he has used the application.
  const bart = await apiAs('bart');
  const alice = await apiAs('alice');
  expect((await bart.get('/api/quizzes?size=1')).ok()).toBe(true);
  const quiz = await createQuizViaApi(alice, { texture: false, timeLimit: 10 });
  const teacher = await browser.newContext();
  const student = await browser.newContext();
  try {
    await useSession(teacher, 'alice');
    const editor = await teacher.newPage();
    await editor.goto(`/quizzes/${quiz.id}/edit`);
    await editor.getByRole('button', { name: catalogText('quiz-editor:moreTime.open') }).click();
    await editor.getByRole('button', { name: catalogText('quiz-time:add.allowance') }).click();
    await editor.getByRole('option', { name: catalogText('quiz-time:allowance.x200') }).click();
    await editor.getByRole('button', { name: catalogText('quiz-time:add.user.choose') }).click();
    const picker = editor.getByRole('dialog', { name: catalogText('quiz-time:picker.user.title') });
    await picker.getByRole('searchbox').fill('Bart');
    await picker.getByRole('button', { name: /Bart/ }).first().click();
    await picker.getByRole('button', { name: catalogText('quiz-time:picker.pick') }).click();
    await expect(editor.getByRole('list', { name: catalogText('quiz-time:list') }).getByRole('listitem')).toHaveCount(
      1,
    );

    await useSession(student, 'bart');
    const page = await student.newPage();
    await page.goto(`/quizzes/${quiz.id}/attempt`);
    // The term and the value of one line of the start screen; the sentence under it says the same minutes.
    const term = page.getByRole('term').filter({ hasText: catalogText('quizzes:detail.params.ownTimeLimit') });
    await expect(term).toBeVisible();
    await expect(term.locator('xpath=following-sibling::dd[1]')).toHaveText(
      formatText(catalogText('quizzes:detail.params.timeLimitValue'), { minutes: 20 }),
    );
    await pressStart(page);
    // Twice the 10 minutes: the clock starts just under 20:00.
    await expect(page.getByRole('timer')).toHaveText(/(20:00|19:[0-5]\d)/);
  } finally {
    await teacher.close();
    await student.close();
    await deleteQuizViaApi(alice, quiz.id);
    await alice.dispose();
    await bart.dispose();
  }
});
