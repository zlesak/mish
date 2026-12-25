// @vitest-environment jsdom
// #611, NAV-008: the public landing page without the scan setting. The buttons depend on the session (a visitor goes to
// sign-in, a signed-in user to the overview and the models); the stage is the stand-in and starts as its poster.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

let i18n: I18n;
const t = (key: string) => i18n.t(key.includes(':') ? key : `shell:${key}`);

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
afterEach(cleanup);

async function renderLanding(user: ReturnType<typeof tokensFor> | null) {
  const setup = await freshAuth(user);
  const { LandingPage } = await import('../../src/landing/LandingPage');
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/']}>
        <LandingPage />
      </MemoryRouter>
    </I18nextProvider>,
  );
  await act(() => setup.client.restore());
}
const hrefs = (name: string) => screen.getAllByRole('link', { name }).map((link) => link.getAttribute('href'));

describe('NAV-008: the landing page', () => {
  it('has one h1 with the title and an anchor for each step', async () => {
    await renderLanding(null);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual([t('home.title')]);
    for (const id of ['intro', 'chapter', 'model', 'quiz']) expect(document.getElementById(id), id).not.toBeNull();
  });

  it('a visitor: both calls go to sign-in, the second button to the chapter', async () => {
    await renderLanding(null);
    expect(hrefs(t('landing:start'))).toEqual(['/sign-in', '/sign-in']);
    expect(hrefs(t('landing:tryIt'))).toEqual(['#chapter']);
    expect(hrefs(t('landing:info'))).toEqual(['/info']);
  });

  it('a signed-in user: the calls go to the overview, the second button to the models', async () => {
    await renderLanding(tokensFor('bart-sub', ['student'], 'Bart'));
    await waitFor(() => expect(hrefs(t('landing:overview'))).toEqual(['/dashboard', '/dashboard']));
    expect(hrefs(t('landing:models'))).toEqual(['/models']);
  });

  it('without the scan setting: the stand-in poster with its labels, no areas, no file of a scan', async () => {
    await renderLanding(null);
    const stage = document.querySelector('[data-stage]')!;
    expect(stage.getAttribute('data-stage')).toBe('poster');
    expect(stage.querySelector('img')!.getAttribute('src')).toBe('/landing/stage/poster-narrow.webp');
    expect(stage.querySelector('source')!.getAttribute('srcset')).toBe('/landing/stage/poster.webp');
    expect(stage.textContent).toContain(t('landing:stage.outer'));
    expect(stage.querySelector('canvas')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(document.body.innerHTML).not.toContain('/landing/scan/');
  });

  it('without the scan nothing invites a choice on a bone: terms and structures are text, the quiz asks for names', async () => {
    await renderLanding(null);
    expect(document.querySelectorAll('#chapter [role="button"]')).toHaveLength(0);
    expect(document.querySelectorAll('#model button, #model input')).toHaveLength(0);
    expect(document.querySelectorAll('#model li')).toHaveLength(20);
    const quiz = document.getElementById('quiz')!;
    expect(quiz.textContent).toContain(i18n.t('landing:quiz.latinFor', { name: 'malý chocholík' }));
    expect([...quiz.querySelectorAll('button')].map((button) => button.textContent)).toContain('trochanter minor');
    expect(document.body.textContent).not.toContain(i18n.t('landing:chapter.title'));
    expect(document.body.textContent).not.toContain(t('landing:stage.hint'));
  });

  it('the teacher part switches its screenshot with the arrow keys', async () => {
    await renderLanding(null);
    const [first] = screen.getAllByRole('tab');
    act(() => first!.focus());
    act(() => void first!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-selected'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    expect(screen.getByAltText(t('landing:teach.quizAlt'))).toBeTruthy();
  });
});
