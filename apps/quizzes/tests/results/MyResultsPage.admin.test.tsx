// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, warmUp } from '../render';
import { fakeApi, json, page, result } from './fakeResultsApi';

// The results listing of an administrator (its own file: the signed-in person stays for the whole file).
const { spy } = fakeApi({ '/api/results': () => json(page([result({ userName: 'Bart Student' })])) });

let i18n: I18n;

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('adam-sub', ['admin'], 'adam')).restore();
  vi.stubGlobal('fetch', spy);
  await warmUp(i18n, '/quizzes/results');
});
afterEach(cleanup);

describe('results listing for an administrator', () => {
  it('#1061: the note below speaks of the results of all quizzes, not of the own ones', async () => {
    render(remote(i18n, '/quizzes/results'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(screen.getByText(i18n.t('quiz-results:results.noteAdmin'))).toBeTruthy();
    expect(screen.queryByText(i18n.t('quiz-results:results.noteTeacher'))).toBeNull();
  });
});
