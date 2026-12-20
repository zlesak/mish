// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { fakeApi, json, problem } from '../dashboard/fake-api';
import { freshAuth, tokensFor } from '../auth';

// #254, NAV-008: the public landing page. The hero buttons depend on the session (a visitor goes to sign-in, a signed-in
// user to the overview and the models), the counts come from the public summary and are hidden when it fails.
let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`shell:${key}`, values);
const summary = { models: 12, chapters: 1234, quizzes: 0 };
let answer: () => Response | Promise<Response>;
const api = fakeApi({ '/api/summary': () => answer() });

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
  vi.stubGlobal('fetch', api.spy);
});
beforeEach(() => {
  answer = () => json(summary);
});
afterEach(() => {
  cleanup();
  api.spy.mockClear();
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
const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

describe('NAV-008: hero (#254)', () => {
  it('one h1 with the title, a direct child of main like the h1 (so CSS order can put the overline above it), and the lead', async () => {
    await renderLanding(null);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual([t('home.title')]);
    const main = screen.getByRole('main');
    expect(screen.getByText(t('landing.overline')).parentElement).toBe(main);
    expect(screen.getByText(t('landing.lead'))).toBeTruthy();
  });

  it('a visitor: "Začít studovat" goes to sign-in, "Prohlédnout modely" to sign-in that returns to /models', async () => {
    await renderLanding(null);
    expect(href(t('landing.start'))).toBe('/sign-in');
    expect(href(t('landing.models'))).toBe('/sign-in?return=%2Fmodels');
  });

  it('a signed-in user: "Začít studovat" goes to the overview, "Prohlédnout modely" to the models', async () => {
    await renderLanding(tokensFor('bart-sub', ['student'], 'Bart'));
    await waitFor(() => expect(href(t('landing.start'))).toBe('/dashboard'));
    expect(href(t('landing.models'))).toBe('/models');
  });

  it('the stage of the model is hidden from assistive technology as a whole and starts as a poster picture with its labels', async () => {
    await renderLanding(null);
    const stage = document.querySelector('[data-stage]')!;
    expect(stage.getAttribute('aria-hidden')).toBe('true');
    expect(stage.getAttribute('data-stage')).toBe('poster');
    expect(stage.querySelector('img')!.getAttribute('alt')).toBe('');
    expect(stage.textContent).toContain(t('landing.stage.outer'));
    expect(stage.textContent).toContain(t('landing.previewHint'));
    expect(stage.querySelector('canvas')).toBeNull();
  });

  it('three study steps in an ordered list under their own heading', async () => {
    await renderLanding(null);
    const section = screen.getByRole('region', { name: t('landing.howTitle') });
    const items = within(section).getAllByRole('listitem');
    expect(items.map((li) => li.querySelector('h3')!.textContent)).toEqual([
      t('landing.step1Title'),
      t('landing.step2Title'),
      t('landing.step3Title'),
    ]);
    expect(within(items[0]!).getByText(t('landing.step1Label'))).toBeTruthy();
  });
});

describe('NAV-008: logo and counts of the cooperation block (#254)', () => {
  it('there is no MISH logo in the block any more', async () => {
    await renderLanding(null);
    const section = screen.getByRole('region', { name: t('landing.coopTitle') });
    expect(section.querySelector('img[src*="mish-logo"]')).toBeNull();
  });

  it.each([
    ['fim-uhk', 'facultyFimAlt', 'https://www.uhk.cz/cs/fakulta-informatiky-a-managementu', '225'],
    ['lfhk', 'facultyLfhkAlt', 'https://www.lfhk.cuni.cz/', '207'],
  ])(
    'the logo of %s: both themes, full name as alt, reserved size, link that opens a new window',
    async (id, key, url, height) => {
      await renderLanding(null);
      const section = screen.getByRole('region', { name: t('landing.coopTitle') });
      const name = t(`landing.${key}`);
      const images = within(section).getAllByRole('img', { name });
      expect(images.map((img) => img.getAttribute('src'))).toEqual([
        `/img/${id}-light-480.png`,
        `/img/${id}-dark-480.png`,
      ]);
      for (const img of images) {
        expect([img.getAttribute('width'), img.getAttribute('height'), img.getAttribute('loading')]).toEqual([
          '480',
          height,
          'lazy',
        ]);
      }
      const link = images[0]!.closest('a')!;
      expect(images[1]!.closest('a')).toBe(link);
      expect(link.getAttribute('href')).toBe(url);
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
      expect(link.textContent).toContain(t('landing.newWindow'));
    },
  );

  it('the block holds exactly the two faculty logos, one list item each', async () => {
    await renderLanding(null);
    const section = screen.getByRole('region', { name: t('landing.coopTitle') });
    expect(within(section).getAllByRole('listitem')).toHaveLength(2);
    expect(section.querySelectorAll('img')).toHaveLength(4);
  });

  it('shows the three counts from the public summary, formatted for the language, as a definition list', async () => {
    await renderLanding(null);
    const section = screen.getByRole('region', { name: t('landing.coopTitle') });
    await waitFor(() => expect(within(section).getAllByRole('definition')).toHaveLength(3));
    const terms = within(section)
      .getAllByRole('term')
      .map((term) => term.textContent);
    expect(terms).toEqual([t('landing.countModels'), t('landing.countChapters'), t('landing.countQuizzes')]);
    const values = within(section)
      .getAllByRole('definition')
      .map((value) => value.textContent?.replace(/\s/g, ' '));
    expect(values).toEqual(['12', '1 234', '0']);
    expect(api.requests('/api/summary')).toHaveLength(1);
  });

  it('while the request runs the block shows no numbers (its space is reserved by CSS)', async () => {
    let release: (response: Response) => void = () => undefined;
    answer = () => new Promise<Response>((resolve) => (release = resolve));
    await renderLanding(null);
    const section = screen.getByRole('region', { name: t('landing.coopTitle') });
    expect(within(section).queryAllByRole('definition')).toHaveLength(0);
    expect(section.querySelector('.counts, [class*="counts"]')).not.toBeNull();
    await act(async () => release(json(summary)));
    await waitFor(() => expect(within(section).getAllByRole('definition')).toHaveLength(3));
  });

  it.each([
    ['a server error', () => problem(500)],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('the counts block is gone after %s, the rest of the page stays', async (_name, failing) => {
    answer = failing;
    await renderLanding(null);
    const section = screen.getByRole('region', { name: t('landing.coopTitle') });
    await waitFor(() => expect(section.querySelector('[class*="counts"]')).toBeNull());
    expect(within(section).queryAllByRole('definition')).toHaveLength(0);
    expect(within(section).getByText(t('landing.coopText'))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('landing.info') }).getAttribute('href')).toBe('/info');
  });

  it.each([
    [
      'an HTML page instead of JSON',
      () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }),
    ],
    ['a body of the wrong shape', () => json({ models: 'many', chapters: 1, quizzes: 1 })],
    ['a negative count', () => json({ models: -1, chapters: 1, quizzes: 1 })],
  ])('the counts block is gone for %s (nothing invented)', async (_name, odd) => {
    answer = odd;
    await renderLanding(null);
    const section = screen.getByRole('region', { name: t('landing.coopTitle') });
    await waitFor(() => expect(section.querySelector('[class*="counts"]')).toBeNull());
    expect(section.textContent).not.toMatch(/NaN|undefined/);
  });

  it('the public summary is asked without waiting for a sign-in and carries nothing of the user', async () => {
    await renderLanding(null);
    await waitFor(() => expect(api.requests('/api/summary')).toHaveLength(1));
    const [, init] = api.spy.mock.calls[0] as unknown as [unknown, RequestInit | undefined];
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    expect(init?.method).toBe('GET');
  });
});
