// @vitest-environment jsdom
// #777: a model that is gone during an attempt (unpublished or deleted: its files answer 404). The letters mean nothing
// without it (as without WebGL 2, #720): no scene, no hint, no letters; an answer given stays.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { TextureClickAttemptQuestion } from '@mish/api-client/assessment';
import { TextureInput } from '../../src/player/questions';

vi.mock('@mish/auth', () => ({ getAccessToken: async () => null }));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => null }));
const viewer = vi.hoisted(() => ({
  props: null as null | { onUnavailable?: (id: string) => void; onError?: (error: Error) => void },
}));
vi.mock('@mish/3d-viewer', () => ({
  fromQuizModel: (model: { modelId: string }) => ({ model: { id: model.modelId }, areas: [], name: null }),
  // "retry" goes away when pressed, as the viewer's button of a failed load does.
  ModelViewer: function Viewer(props: NonNullable<typeof viewer.props>) {
    viewer.props = props;
    const [retried, setRetried] = useState(false);
    return (
      <>
        <button type="button">scene tool</button>
        {retried ? null : (
          <button type="button" onClick={() => setRetried(true)}>
            retry
          </button>
        )}
      </>
    );
  },
}));
await import('../../src/player/TextureScene');

const question = (fileId: string) =>
  ({
    type: 'TEXTURE_CLICK',
    questionId: `q-${fileId}`,
    textureId: 't',
    model: { modelId: `m-${fileId}`, version: 1, fileId, textures: [] },
    letters: [{ letter: 'A', color: '#00ff00' }],
  }) as unknown as TextureClickAttemptQuestion;

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const onChange = vi.fn();
const view = (fileId: string, letter?: string) => (
  <I18nextProvider i18n={i18n}>
    <MemoryRouter>
      <TextureInput
        question={question(fileId)}
        answer={letter ? { type: 'TEXTURE_CLICK', letter } : undefined}
        onChange={onChange}
        onDraft={vi.fn()}
        onFlush={vi.fn()}
      />
    </MemoryRouter>
  </I18nextProvider>
);
const region = () => document.querySelector('p[role="status"][aria-live]')!;
const gone = async () => {
  await screen.findByRole('button', { name: 'scene tool' });
  act(() => viewer.props!.onUnavailable!('m'));
};

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['quiz-player'] });
});
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
});
afterEach(cleanup);

describe('a question about a model that is gone, during an attempt (#777)', () => {
  for (const lng of ['cs', 'en'] as const) {
    it(`${lng}: says so instead of the scene, the hint and the letters; the answer given stays`, async () => {
      await i18n.changeLanguage(lng);
      try {
        render(view('f1', 'A'));
        await gone();
        expect(screen.getByText(t('player.texture.modelGoneTitle'))).toBeTruthy();
        expect(screen.getByText(t('player.texture.modelGoneBody'))).toBeTruthy();
        expect(screen.getByText(t('player.texture.answered', { letter: 'A' }))).toBeTruthy();
        expect(screen.queryByRole('region')).toBeNull();
        expect(screen.queryByRole('button', { name: 'scene tool' })).toBeNull();
        expect(screen.queryByRole('radio')).toBeNull();
        expect(screen.queryByText(t('player.texture.hint'))).toBeNull();
        expect(screen.queryByText(t('player.texture.lettersHint'))).toBeNull();
        expect(onChange).not.toHaveBeenCalled();
      } finally {
        await i18n.changeLanguage('cs');
      }
    });
  }

  it('the next question with another model is answered as usual', async () => {
    const shown = render(view('f1'));
    await gone();
    shown.rerender(view('f2'));
    expect(await screen.findByRole('button', { name: 'scene tool' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: t('player.texture.letter', { letter: 'A' }) })).toBeTruthy();
  });

  it('a model that only failed to load keeps the scene and the letters', async () => {
    render(view('f1'));
    await screen.findByRole('button', { name: 'scene tool' });
    act(() => viewer.props!.onError?.(new Error('download failed: 500')));
    expect(screen.getByRole('button', { name: 'scene tool' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: t('player.texture.letter', { letter: 'A' }) })).toBeTruthy();
    expect(screen.queryByText(t('player.texture.modelGoneTitle'))).toBeNull();
  });

  it('is said by a polite region that was there before, empty', async () => {
    render(view('f1'));
    const before = region();
    expect(before.getAttribute('aria-live')).toBe('polite');
    expect(before.textContent).toBe('');
    await gone();
    expect(region()).toBe(before);
    expect(before.textContent).toContain(t('player.texture.modelGoneBody'));
    const message = screen.getByText(t('player.texture.modelGoneTitle'));
    expect(message.closest('[aria-live]')!.getAttribute('aria-live')).toBe('off');
    expect(document.activeElement).toBe(document.body);
  });

  for (const [where, target] of [
    ['the scene', () => screen.getByRole('button', { name: 'scene tool' })],
    ['the letters', () => screen.getByRole('radio', { name: t('player.texture.letter', { letter: 'A' }) })],
  ] as const) {
    it(`the focus that was in ${where} goes to the message, which is then not announced too`, async () => {
      render(view('f1'));
      await screen.findByRole('button', { name: 'scene tool' });
      target().focus();
      await gone();
      // The body has the text too, but not the attribute.
      expect(document.activeElement!.getAttribute('tabindex')).toBe('-1');
      expect(document.activeElement!.textContent).toContain(t('player.texture.modelGoneTitle'));
      expect(region().textContent).toBe('');
    });
  }

  it('the focus that fell from "try again" of a failed load still goes to the message', async () => {
    render(view('f1'));
    const retry = await screen.findByRole('button', { name: 'retry' });
    retry.focus();
    fireEvent.click(retry);
    expect(document.activeElement).toBe(document.body);
    await gone();
    // The body has the text too, but not the attribute.
    expect(document.activeElement!.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement!.textContent).toContain(t('player.texture.modelGoneTitle'));
    expect(region().textContent).toBe('');
  });

  it('a focus that left the scene before is not taken back', async () => {
    render(view('f1'));
    (await screen.findByRole('button', { name: 'scene tool' })).focus();
    const outside = document.body.appendChild(document.createElement('button'));
    outside.focus();
    outside.blur();
    await gone();
    expect(document.activeElement).toBe(document.body);
    outside.remove();
  });

  it('nor after a press elsewhere on the page', async () => {
    render(view('f1'));
    const tool = await screen.findByRole('button', { name: 'scene tool' });
    tool.focus();
    tool.blur();
    fireEvent.pointerDown(document.body);
    await gone();
    expect(document.activeElement).toBe(document.body);
  });
});
