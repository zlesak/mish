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
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice')).restore();
  await warmUp(i18n, '/quizzes/novy');
});

describe('teacher', () => {
  it.each([
    ['/quizzes/novy', 'quiz-editor', 'create.title'],
    ['/quizzes/abc/upravit', 'quiz-editor', 'edit.title'],
    ['/quizzes/abc/vysledky', 'quiz-results', 'overview.title'],
  ])('%s is behind the teacher guard', async (path, ns, key) => {
    render(remote(i18n, path));
    expect(await heading(ns, key)).toBeTruthy();
    expect(document.querySelector('[data-require-role="teacher"]')).not.toBeNull();
  });
});
