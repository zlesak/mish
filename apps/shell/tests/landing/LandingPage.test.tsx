// @vitest-environment jsdom
// #611, NAV-008: the public landing page without the scan setting. The buttons depend on the session (a visitor goes to
// sign-in, a signed-in user to the overview and the models); the stage is the schematic femur (#853) and starts as its poster.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { schematic } from '../../src/landing/stage';
import { freshAuth, tokensFor } from '../auth';

let i18n: I18n;
const t = (key: string) => i18n.t(key.includes(':') ? key : `shell:${key}`);

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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

  it.each([true, false])('links to the sample chapter only when one is public (%s)', async (available) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ available })));
    vi.stubGlobal('fetch', fetch);
    await renderLanding(null);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/public-sample/status', expect.anything()));
    await act(async () => undefined);
    expect(
      screen.queryAllByRole('link', { name: t('landing:sample.link') }).map((a) => a.getAttribute('href')),
    ).toEqual(available ? ['/chapters/sample'] : []);
  });

  it('tells a visitor for whom MISH is, where the invitations of the other pages lead', async () => {
    await renderLanding(null);
    const passage = document.querySelector('#for-whom')!;
    expect(passage.textContent).toContain(t('landing:forWhom.who'));
    expect(passage.querySelector('a')!.getAttribute('href')).toBe('/info#contact');
  });

  it('a signed-in user: the calls go to the overview, the second button to the models', async () => {
    await renderLanding(tokensFor('bart-sub', ['student'], 'Bart'));
    await waitFor(() => expect(hrefs(t('landing:overview'))).toEqual(['/dashboard', '/dashboard']));
    expect(hrefs(t('landing:models'))).toEqual(['/models']);
  });

  it('without the scan setting: the poster of the schematic femur with its labels, no file of a scan', async () => {
    await renderLanding(null);
    const stage = document.querySelector('[data-stage]')!;
    expect(stage.getAttribute('data-stage')).toBe('poster');
    expect(stage.querySelector('img')!.getAttribute('src')).toBe('/landing/stage/poster-narrow.webp');
    expect(stage.querySelector('source')!.getAttribute('srcset')).toBe('/landing/stage/poster.webp');
    expect(stage.textContent).toContain('caput femoris');
    expect(stage.querySelector('canvas')).toBeNull();
    expect(document.body.innerHTML).not.toContain('/landing/scan/');
  });

  it('says that the model is schematic and generated, and calls it a scan nowhere', async () => {
    await renderLanding(null);
    const plate = document.querySelector('#intro p[class*="plate"]')!;
    expect(plate.textContent).toBe(
      i18n.t('landing:plateSchematic', { name: 'Femur', count: document.querySelectorAll('#model li').length }),
    );
    expect(document.body.textContent).not.toContain(
      i18n.t('landing:plate', { name: 'Femur', count: document.querySelectorAll('#model li').length }),
    );
  });

  it('lists the structures the model has', async () => {
    await renderLanding(null);
    const listed = [...document.querySelectorAll('#model li')].map((item) => item.textContent);
    expect(listed).toEqual(schematic.areas.list.map((area) => area.key));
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
