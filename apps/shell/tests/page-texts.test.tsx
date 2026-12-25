// @vitest-environment jsdom
// #818: the texts of a page come with the page. No key and no empty place is shown while they are on their way, and
// ones that do not come are a failed page, not keys.
import { render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, useTranslation } from '@mish/i18n';
import { pageTexts, WithTexts } from '../src/texts';
import { requireTexts } from '../src/tour/TourHost';

const gate = vi.hoisted(() => ({ open: () => {}, wait: Promise.resolve() as Promise<void>, fail: false }));
const tour = vi.hoisted(() => ({ fail: true }));
vi.mock('../../../packages/i18n/locales/cs/tour.json', async (original) => {
  if (tour.fail) throw new Error('Loading chunk failed.');
  return original();
});
vi.mock('../../../packages/i18n/locales/cs/info.json', async (original) => {
  await gate.wait;
  if (gate.fail) throw new Error('Loading chunk failed.');
  return original();
});

// The failed page itself (with the shell's header) is PartFailed.test.tsx's.
vi.mock('../src/errors/PartFailed', () => ({ PageFailed: () => <p role="alert">failed page</p> }));

afterEach(() => vi.restoreAllMocks());

function Title() {
  const { t } = useTranslation('info');
  return <h1>{t('title')}</h1>;
}

const page = (i18n: Awaited<ReturnType<typeof createI18n>>, code?: () => Promise<unknown>) =>
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <Suspense fallback={<p>waiting</p>}>
          <WithTexts namespaces={['info']} code={code}>
            <Title />
          </WithTexts>
        </Suspense>
      </MemoryRouter>
    </I18nextProvider>,
  );

describe('the texts of a page (#818)', () => {
  it('names the catalogues of each of the three pages, and none for another', () => {
    expect(['/', '/info', '/profile', '/dashboard'].map(pageTexts)).toEqual([
      ['landing'],
      ['info'],
      ['profile', 'study'],
      [],
    ]);
  });

  it('shows a failed page instead of keys when they do not come', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    gate.fail = true;
    const i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
    page(i18n);
    expect((await screen.findByRole('alert')).textContent).toBe('failed page');
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('shows nothing of the page before its texts are here, and asks for its code meanwhile', async () => {
    gate.fail = false;
    gate.wait = new Promise((open) => (gate.open = open));
    vi.resetModules();
    const i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
    const code = vi.fn(() => Promise.resolve());
    page(i18n, code);
    expect(screen.getByText('waiting')).toBeDefined();
    expect(screen.queryByRole('heading')).toBeNull();
    expect(code).toHaveBeenCalled();
    gate.open();
    await waitFor(() => expect(screen.getByRole('heading').textContent).toBe(i18n.t('info:title')));
  });

  it('does not start the tour without its texts, and asks for them again the next time', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
    await expect(requireTexts(i18n)).rejects.toThrow('did not arrive');
    await i18n.reloadResources(['cs'], 'tour');
    await expect(requireTexts(i18n)).rejects.toThrow('did not arrive');
    tour.fail = false;
    await expect(requireTexts(i18n)).resolves.toBeUndefined();
  });
});
