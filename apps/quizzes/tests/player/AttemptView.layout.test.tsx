// @vitest-environment jsdom
// #613: the question on a model beside its scene. The scene stands in the page's stage, outside the question's fieldset,
// and stays for the next question on the same model; a late click in it never answers that next question.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { TextureClickAttemptQuestion } from '@mish/api-client/assessment';
import { TextureInput } from '../../src/player/questions';
import { SceneStageContext } from '../../src/player/sceneStage';
import { TimeWarningContext, useTimeWarning } from '../../src/player/timeWarning';

const viewer = vi.hoisted(() => ({
  mounts: 0,
  /** What a viewer made now says first. */
  first: 'idle',
  props: null as null | {
    onAreaSelect?: (area: { letter: string } | null) => void;
    onUnavailable?: (modelId: string) => void;
    fullscreenContent?: import('react').ReactNode;
    onFullscreenChange?: (active: boolean) => void;
  },
}));
vi.mock('@mish/auth', () => ({ getAccessToken: async () => null }));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => null }));
vi.mock('@mish/3d-viewer', async () => {
  const { useEffect, useState: state } = await import('react');
  return {
    fromQuizModel: (model: { modelId: string }, q: { textureId: string }) => ({
      model: { id: model.modelId, textures: [{ id: q.textureId }] },
      areas: [],
      name: null,
    }),
    // As in the quiz mode: another texture is another viewer.
    ModelViewer: (props: NonNullable<typeof viewer.props> & { activeTextureId?: string }) => (
      <Viewer key={props.activeTextureId} {...props} />
    ),
  };
  function Viewer(props: NonNullable<typeof viewer.props>) {
    useEffect(() => {
      viewer.props = props;
    });
    useEffect(() => {
      viewer.mounts += 1;
    }, []);
    const [phase, setPhase] = state(viewer.first);
    const [full, setFull] = state(false);
    useEffect(() => {
      if (!full) return undefined;
      props.onFullscreenChange?.(true);
      return () => props.onFullscreenChange?.(false);
      // eslint-disable-next-line react-hooks/exhaustive-deps, @eslint-react/exhaustive-deps
    }, [full]);
    return (
      <div data-viewer-state={phase}>
        <button type="button" onClick={() => setFull(!full)}>
          full
        </button>
        {full ? <div data-testid="full">{props.fullscreenContent}</div> : null}
        <button type="button" onClick={() => setPhase('error')}>
          fail
        </button>
        <button type="button" onClick={() => setPhase('loading')}>
          retry
        </button>
        <button type="button" onClick={() => setPhase('idle')}>
          drawn
        </button>
        <button type="button" onClick={() => setPhase('cancelled')}>
          cancel
        </button>
        <button type="button" onClick={() => setPhase('lost')}>
          lose
        </button>
      </div>
    );
  }
});
await import('../../src/player/TextureScene');

const question = (n: number, texture = 't') =>
  ({
    type: 'TEXTURE_CLICK',
    questionId: `q${n}`,
    questionText: `Kde je oblast ${n}?`,
    textureId: texture,
    model: { modelId: 'm', version: 1, fileId: 'f', textures: [] },
    letters: [
      { letter: 'A', color: '#00ff00' },
      { letter: 'B', color: '#0000ff' },
    ],
  }) as unknown as TextureClickAttemptQuestion;

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const onChange = vi.fn();

interface PageProps {
  n: number;
  letter?: string;
  disabled?: boolean;
  /** From 64rem the model stands beside the question, narrower inside it. */
  wide?: boolean;
  texture?: string;
  /** The question's own part is on the page. */
  shown?: boolean;
}
function Page({ n, letter, disabled, wide = true, texture, shown = true }: PageProps) {
  const [stage, setStage] = useState<HTMLElement | null>(null);
  return (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <SceneStageContext value={{ stage, wide }}>
          <fieldset disabled={disabled}>
            <legend id="quiz-step" tabIndex={-1}>
              step
            </legend>
            {shown ? (
              <TextureInput
                question={question(n, texture)}
                answer={letter ? { type: 'TEXTURE_CLICK', letter } : undefined}
                onChange={onChange}
                onDraft={vi.fn()}
                onFlush={vi.fn()}
                {...(disabled ? { disabled } : {})}
              />
            ) : null}
          </fieldset>
          <div data-testid="stage" ref={setStage} />
        </SceneStageContext>
      </MemoryRouter>
    </I18nextProvider>
  );
}
/** The page of a timed attempt: the minute comes up by a button, as the countdown would raise it. */
function Timed({ n = 1 }: { n?: number }) {
  const { came, raise, onFullscreen } = useTimeWarning();
  return (
    <TimeWarningContext value={{ up: came !== null, early: false, speak: came === 'full', onFullscreen }}>
      <button type="button" onClick={() => raise(false)}>
        minute
      </button>
      <span data-testid="came">{came}</span>
      <Page n={n} />
    </TimeWarningContext>
  );
}
const drawn = () => screen.findByRole('button', { name: 'fail' });
const scene = () => screen.getByRole('region', { name: t('player.texture.scene') });
const press = () => fireEvent.pointerDown(scene());
const pick = (letter: string) => act(() => viewer.props!.onAreaSelect!({ letter }));
const radios = () => screen.queryAllByRole('radio');

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['quiz-player'] });
});
beforeEach(() => {
  viewer.first = 'idle';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
  viewer.mounts = 0;
});
afterEach(() => {
  cleanup();
  onChange.mockClear();
});

describe('the model in full screen when the layout changes', () => {
  const full = () => fireEvent.click(screen.getByRole('button', { name: 'full' }));
  const slot = () => scene().closest('[data-scene-slot]');

  it.each([
    ['narrower', true],
    ['wider', false],
  ])('stays where it is while full screen lasts, and moves after it: %s', async (_name, wide) => {
    const shown = render(<Page n={1} wide={wide} />);
    await drawn();
    const box = scene().parentElement!;
    const parent = box.parentElement;
    full();
    shown.rerender(<Page n={1} wide={!wide} />);
    expect(box.parentElement).toBe(parent);
    expect(within(screen.getByTestId('full')).getAllByRole('radio')).toHaveLength(2);
    screen.getByRole('button', { name: 'full' }).focus();
    full();
    expect(screen.getByTestId('stage').contains(box)).toBe(!wide);
    expect(!!slot()).toBe(wide);
    expect(radios()).toHaveLength(2);
    // The move does not take the focus from the button that left full screen.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'full' }));
  });

  it('stays also when the window changes before the page hears of the full screen', async () => {
    const shown = render(<Page n={1} />);
    await drawn();
    const box = scene().parentElement!;
    // As the browser's own full screen: the element is there before its change event.
    Object.defineProperty(document, 'fullscreenElement', { value: scene().firstElementChild, configurable: true });
    shown.rerender(<Page n={1} wide={false} />);
    expect(screen.getByTestId('stage').contains(box)).toBe(true);
    Reflect.deleteProperty(document, 'fullscreenElement');
  });
});

describe('a question on a model in the layout with a stage (#613)', () => {
  it('puts the scene into the stage, outside the fieldset, and keeps it for the next question of the model', async () => {
    const shown = render(<Page n={1} />);
    await drawn();
    expect(screen.getByTestId('stage').contains(scene())).toBe(true);
    expect(scene().closest('fieldset')).toBeNull();
    shown.rerender(<Page n={2} />);
    await drawn();
    expect(viewer.mounts).toBe(1);
  });

  it('a press in the scene answers the question it began on only', async () => {
    const shown = render(<Page n={1} />);
    await drawn();
    press();
    pick('A');
    expect(onChange).toHaveBeenLastCalledWith({ type: 'TEXTURE_CLICK', letter: 'A' });
    onChange.mockClear();
    press();
    shown.rerender(<Page n={2} />);
    pick('B');
    expect(onChange).not.toHaveBeenCalled();
    press();
    pick('B');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('takes no press while the quiz is being handed in', async () => {
    render(<Page n={1} disabled />);
    await drawn();
    press();
    pick('A');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('each letter has a sample of its colour, and the radio is named by the letter only', async () => {
    render(<Page n={1} />);
    await drawn();
    expect(radios().map((r) => r.getAttribute('aria-label'))).toEqual(
      ['A', 'B'].map((letter) => t('player.texture.letter', { letter })),
    );
    const sample = radios()[0]!.parentElement!.querySelector<HTMLElement>('[style]')!;
    expect(sample.style.backgroundColor).toBe('rgb(0, 255, 0)');
    expect(sample.getAttribute('aria-hidden')).toBe('true');
    expect(sample.textContent).toBe('');
  });

  it('a model that failed to load keeps the scene with its retry; the hint and the letters go until it is drawn', async () => {
    render(<Page n={1} letter="A" />);
    await drawn();
    fireEvent.click(screen.getByRole('button', { name: 'fail' }));
    await vi.waitFor(() => expect(radios()).toHaveLength(0));
    expect(screen.queryByText(t('player.texture.hint'))).toBeNull();
    expect(screen.queryByText(t('player.texture.lettersHint'))).toBeNull();
    expect(screen.getByText(t('player.texture.answered', { letter: 'A' }))).toBeTruthy();
    expect(screen.getByRole('button', { name: 'retry' })).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'retry' })));
    expect(radios()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'drawn' }));
    await vi.waitFor(() => expect(radios()).toHaveLength(2));
    expect(screen.getByText(t('player.texture.hint'))).toBeTruthy();
  });

  it('narrow: the model stands under the question and what is picked, above the letters; widening keeps it', async () => {
    const shown = render(<Page n={1} letter="A" wide={false} />);
    await drawn();
    const picked = screen.getByText(t('player.texture.selected', { letter: 'A' }));
    const before = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(scene().closest('fieldset')).toBeTruthy();
    expect(before(picked, scene())).toBe(true);
    expect(before(scene(), screen.getByText(t('player.texture.hint')))).toBe(true);
    expect(before(scene(), radios()[0]!)).toBe(true);
    shown.rerender(<Page n={1} letter="A" wide />);
    expect(screen.getByTestId('stage').contains(scene())).toBe(true);
    expect(screen.getAllByText(t('player.texture.selected', { letter: 'A' }))).toHaveLength(1);
    expect(viewer.mounts).toBe(1);
  });

  it('a model that is gone leaves no scene behind: the stage is empty, so the question takes the page', async () => {
    render(<Page n={1} />);
    await drawn();
    expect(screen.getByTestId('stage').childElementCount).toBe(1);
    act(() => viewer.props!.onUnavailable!('m'));
    expect(await screen.findByText(t('player.texture.modelGoneBody'))).toBeTruthy();
    expect(screen.getByTestId('stage').childElementCount).toBe(0);
  });

  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  /** The observer of the viewer's state reports a tick later. */
  const settled = () => act(async () => {});

  it('a try again with the page rendered meanwhile brings the letters back once the model is drawn', async () => {
    const shown = render(<Page n={1} />);
    await drawn();
    click('fail');
    await settled();
    expect(radios()).toHaveLength(0);
    click('retry');
    shown.rerender(<Page n={1} />);
    click('drawn');
    await settled();
    expect(radios()).toHaveLength(2);
  });

  it('a next question on the same model that draws has its letters, whatever the one before did', async () => {
    const shown = render(<Page n={1} texture="t1" />);
    await drawn();
    click('fail');
    await settled();
    viewer.first = 'starting';
    shown.rerender(<Page n={2} texture="t2" />);
    await settled();
    click('drawn');
    await settled();
    expect(radios()).toHaveLength(2);
  });

  it.each([
    ['cancelled', 'cancel'],
    ['lost (the WebGL context)', 'lose'],
  ])('a model that is %s is no model: no letters until it is drawn', async (_, name) => {
    render(<Page n={1} />);
    await drawn();
    click(name);
    await settled();
    expect(radios()).toHaveLength(0);
    click('drawn');
    await settled();
    expect(radios()).toHaveLength(2);
  });

  it('the keyboard on a letter goes to the question when the load fails', async () => {
    render(<Page n={1} />);
    await drawn();
    act(() => radios()[0]!.focus());
    click('fail');
    await settled();
    expect(document.activeElement?.id).toBe('quiz-step');
  });

  it('the scene’s box leaves the stage with its question', async () => {
    const page = render(<Page n={1} />);
    await drawn();
    page.rerender(<Page n={1} shown={false} />);
    expect(screen.getByTestId('stage').childElementCount).toBe(0);
  });

  it('a pick is not said by the page: the radio and the viewer’s row say it', async () => {
    render(<Page n={1} letter="A" />);
    await drawn();
    const picked = screen.getByText(t('player.texture.selected', { letter: 'A' }));
    expect(picked.closest('[role="status"], [aria-live]')).toBeNull();
  });

  it('in full screen the letters are there instead of in the page: one group, the same answer, shut when handing in', async () => {
    const shown = render(<Page n={1} letter="B" />);
    await drawn();
    expect(screen.queryByTestId('full')).toBeNull();
    click('full');
    expect(radios()).toHaveLength(2);
    expect(radios().every((radio) => screen.getByTestId('full').contains(radio))).toBe(true);
    expect((radios()[1] as HTMLInputElement).checked).toBe(true);
    fireEvent.click(radios()[0]!);
    expect(onChange).toHaveBeenCalledWith({ type: 'TEXTURE_CLICK', letter: 'A' });
    shown.rerender(<Page n={1} letter="A" disabled />);
    expect(radios()[0]!.closest('fieldset:disabled')).toBeTruthy();
    click('full');
    expect(screen.queryByTestId('full')).toBeNull();
    expect(radios()).toHaveLength(2);
    expect((radios()[0] as HTMLInputElement).checked).toBe(true);
  });

  it('in full screen the text of the question stands above the letters, and only there', async () => {
    render(<Page n={1} />);
    await drawn();
    click('full');
    const text = within(screen.getByTestId('full')).getByText(question(1).questionText);
    expect(text.compareDocumentPosition(radios()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    click('full');
    expect(screen.queryByText(question(1).questionText)).toBeNull();
  });

  const warningTitle = () => t('player.timer.warningTitle');
  const region = () => screen.getByTestId('full').querySelector('[aria-live="assertive"]')!;
  const shownInFull = () => within(screen.getByTestId('full')).queryByText(warningTitle());

  it('#876: the minute that comes up in full screen is seen there and said once, by a region there before it', async () => {
    render(<Timed />);
    await drawn();
    click('full');
    const before = region();
    expect(before.textContent).toBe('');
    click('minute');
    expect(shownInFull()).toBeTruthy();
    expect(region()).toBe(before);
    expect(before.textContent).toContain(t('player.timer.warningText'));
    // Above what scrolls, so it lies over no letter that the keyboard reaches.
    const scrolled = within(screen.getByTestId('full')).getByText(question(1).questionText).parentElement!;
    expect(within(scrolled).getAllByRole('radio').length).toBeGreaterThan(0);
    expect(scrolled.contains(shownInFull())).toBe(false);
    // The visible copy is not read a second time, and is no live region of its own.
    expect(shownInFull()!.closest('[aria-hidden="true"]')).toBeTruthy();
    expect(within(screen.getByTestId('full')).queryByRole('alert')).toBeNull();
    // Leaving and entering again shows it and says nothing.
    click('full');
    expect(screen.getByTestId('came').textContent).toBe('said');
    click('full');
    expect(shownInFull()).toBeTruthy();
    expect(region().textContent).toBe('');
  });

  it('#876: a minute that came up on the page is shown in full screen, not said again', async () => {
    render(<Timed />);
    await drawn();
    click('minute');
    expect(screen.getByTestId('came').textContent).toBe('page');
    click('full');
    expect(shownInFull()).toBeTruthy();
    expect(shownInFull()!.closest('[aria-hidden="true"]')).toBeNull();
    expect(region().textContent).toBe('');
    click('full');
    expect(screen.getByTestId('came').textContent).toBe('page');
  });

  it('#876: a viewer that failed in full screen still shows the minute', async () => {
    render(<Timed />);
    await drawn();
    click('full');
    click('fail');
    await settled();
    click('minute');
    expect(shownInFull()).toBeTruthy();
    expect(radios()).toHaveLength(0);
  });

  it('a viewer that fails in full screen offers no letters there either', async () => {
    render(<Page n={1} />);
    await drawn();
    click('full');
    expect(radios()).toHaveLength(2);
    click('fail');
    await settled();
    expect(radios()).toHaveLength(0);
  });
});

describe('a phone on its side (#999)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('beside the model the letters come before the long instruction, so they are seen without scrolling', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('(height < 35rem)'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    render(<Page n={1} wide />);
    await drawn();
    const hint = screen.getByText(t('player.texture.hint'));
    expect(screen.getByText(t('player.texture.tap'))).toBeTruthy();
    expect(radios()[0]!.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });
});
