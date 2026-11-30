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
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'Carol')).restore();
  await warmUp(i18n, '/quizzes/abc/upravit');
});

describe('admin without the teacher role (D2)', () => {
  it('reaches the edit route without the teacher guard (the page decides per quiz)', async () => {
    render(remote(i18n, '/quizzes/abc/upravit'));
    expect(await heading('quiz-editor', 'edit.title')).toBeTruthy();
    expect(document.querySelector('[data-require-role]')).toBeNull();
  });

  it('still meets the teacher guard when creating', async () => {
    render(remote(i18n, '/quizzes/novy'));
    expect(await heading('quiz-editor', 'create.title')).toBeTruthy();
    expect(document.querySelector('[data-require-role="teacher"]')).not.toBeNull();
  });

  it('reaches the overview route without the teacher guard (R49: an admin reads every result; the API decides per quiz)', async () => {
    render(remote(i18n, '/quizzes/abc/vysledky'));
    expect(await heading('quiz-results', 'overview.title')).toBeTruthy();
    expect(document.querySelector('[data-require-role]')).toBeNull();
  });
});
