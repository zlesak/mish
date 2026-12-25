// @vitest-environment jsdom
// nfr.md: the editor's route already carries the viewer, so it downloads no catalogue it shows nothing from: its
// waiting title and text are the shell's own, the same words as the `quizzes` ones.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it } from 'vitest';
import { createI18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import { remote, stubEmptyApi } from './render';

afterEach(cleanup);
beforeAll(async () => {
  stubEmptyApi();
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
});

it.each(['/quizzes/new', '/quizzes/abc/edit'])('%s reads nothing of the listing catalogue', async (path) => {
  const i18n = await createI18n({ namespaces: ['shell'] });
  render(remote(i18n, path));
  await screen.findByRole('heading', { level: 1 }, { timeout: 8000 });
  await screen.findByRole('heading', { level: 1, name: /kvíz/i });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(i18n.hasLoadedNamespace('quiz-editor')).toBe(true);
  expect(i18n.hasResourceBundle('cs', 'quizzes')).toBe(false);
});

it('the waiting texts of the editor are the words the listing uses', async () => {
  for (const language of ['cs', 'en']) {
    const i18n = await createI18n({ language: language as 'cs', namespaces: ['shell', 'quizzes'] });
    expect(i18n.t('shell:nav.quizzes')).toBe(i18n.t('quizzes:page.title'));
    expect(i18n.t('shell:remote.loading')).toBe(i18n.t('quizzes:common.loading'));
  }
});
