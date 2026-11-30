// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './test/auth';
import { loadI18n, remote, stubEmptyApi, warmUp } from './test/render';

// One persona per file: @mish/auth is configured once per module graph. The stage 1 pages are what M3-8, M3-9 and
// M3-10 replace; what is pinned here is the routing: which page and which guard each route gets.
let i18n: I18n;
const title = (ns: string, key: string) => i18n.t(key, { ns });
const heading = (ns: string, key: string) => screen.findByRole('heading', { level: 1, name: title(ns, key) });
afterEach(() => cleanup());
beforeAll(async () => {
  stubEmptyApi();
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
  await warmUp(i18n, '/quizzes');
});

describe('student', () => {
  it.each([
    ['/quizzes', 'quizzes', 'page.title'],
    ['/quizzes/abc', 'quizzes', 'detail.title'],
    ['/quizzes/abc/pokus', 'quizzes', 'attempt.title'],
    ['/quizzes/vysledky', 'quiz-results', 'results.title'],
    ['/quizzes/vysledky/r1', 'quiz-player', 'result.title'],
  ])('%s shows its own page, without a role guard', async (path, ns, key) => {
    render(remote(i18n, path));
    expect(await heading(ns, key)).toBeTruthy();
    expect(document.querySelector('[data-require-role]')).toBeNull();
  });
});
