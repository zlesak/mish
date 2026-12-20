// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { fakeApi, json } from '../dashboard/fake-api';
import { freshAuth } from '../auth';

// #295: while the release has no stage model (stage.ts names none) the landing page keeps the drawing, as it does for
// the videos (videos.ts).
vi.mock('../../src/landing/stage', () => ({
  heroStage: undefined,
  POSTER_SIZE: { width: 640, height: 400 },
  stageFiles: () => [],
}));

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
  vi.stubGlobal('fetch', fakeApi({ '/api/summary': () => json({ models: 1, chapters: 1, quizzes: 1 }) }).spy);
});
afterEach(cleanup);

describe('landing page without a stage model (#295)', () => {
  it('shows the model drawing with its hint, no stage and no image file', async () => {
    const setup = await freshAuth(null);
    const { LandingPage } = await import('../../src/landing/LandingPage');
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/']}>
          <LandingPage />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await act(() => setup.client.restore());
    const art = document.querySelector('[aria-hidden="true"]:has(> svg)')!;
    expect(art.textContent).toContain('Caput femoris');
    expect(art.textContent).toContain(i18n.t('shell:landing.previewHint'));
    expect(art.querySelector('img')).toBeNull();
    expect(document.querySelector('[data-stage]')).toBeNull();
  });
});
