// @vitest-environment jsdom
// #1058: the line about what the teacher sees is the student's only. A file of its own: one signed-in user per page.
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from '@mish/i18n';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, testQueryClient } from '../render';
import QuizSection from '../../src/reader/QuizSection';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

afterEach(() => cleanup());

describe('Ověřte si znalosti for a teacher', () => {
  it('lists the quiz without saying what the teacher sees', async () => {
    await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
    const i18n = await loadI18n();
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'https://app');
      if (pathname === '/api/quizzes')
        return json({ elements: [{ id: 'q1', name: 'Kosti stehna', timeLimit: 0, questionCount: 8 }], total: 1 });
      return json(pathname === '/api/attempts/mine' ? [] : { elements: [], total: 0 });
    });
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={testQueryClient()}>
          <QuizSection chapterId="c1" />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(screen.queryByText(i18n.t('chapters:reader.quizzes.teacherSees'))).toBeNull();
  });
});
