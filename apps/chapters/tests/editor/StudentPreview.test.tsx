// @vitest-environment jsdom
import { act, cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useImperativeHandle } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Model } from '@mish/api-client/models';
import type { ChapterContent } from '@mish/content';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import type { SceneViewProps } from '../../src/reader/SceneView';
import { StudentPreview, type StudentPreviewProps } from '../../src/editor/StudentPreview';

// "Náhled pro studenty ukazuje stejný DOM jako čtení" (M2-10 Done): the preview and the reader render the same
// chapter; the text of every step must be the same markup. The scene stand-in reports the same areas to both, so area
// links are judged alike.
const highlightArea = vi.hoisted(() => vi.fn(() => true));
const closed = vi.fn();
/** The reader's own choice in the viewer's area list. */
let chooseInViewer: (color: string) => void;
vi.mock('../../src/reader/SceneView', () => ({
  default: function SceneStub({ activeModelId, onAreas, onAreaSelect, viewerRef }: SceneViewProps) {
    useImperativeHandle(
      viewerRef,
      () =>
        ({
          highlightArea: (...args: [string, string, string]) => {
            highlightArea(...(args as unknown as []));
            onAreaSelect?.({ textureId: args[1], color: args[2] });
            return true;
          },
          showWholeModel: () => onAreaSelect?.(null),
          focusSelectedArea: () => Promise.resolve(true),
        }) as never,
    );
    useEffect(() => {
      chooseInViewer = (color) => onAreaSelect?.({ textureId: 'mask', color });
    });
    useEffect(
      () =>
        onAreas(activeModelId, [
          { textureId: 'mask', color: '#ff0000', label: 'Chocholík' },
          { textureId: 'mask', color: '#00ff00', label: 'Krček' },
        ]),
      [activeModelId, onAreas],
    );
    return <p>scene {activeModelId}</p>;
  },
}));

const content: ChapterContent = {
  blocks: [
    { id: 'i1', type: 'paragraph', data: { text: 'Úvod <b>tučně</b>.' } },
    { id: 's1', type: 'header', data: { text: 'Hlavice', level: 1 } },
    {
      id: 'p1',
      type: 'paragraph',
      data: {
        text: 'Leží tu <mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-area-id="a-choch">chocholík</mark> a <a href="https://example.org">odkaz</a>.',
      },
    },
    { id: 'h2', type: 'header', data: { text: 'Krček', level: 2 } },
    { id: 'l1', type: 'list', data: { style: 'ordered', items: [{ content: 'jedna', items: [] }] } },
    { id: 's2', type: 'header', data: { text: 'Tělo', level: 1 } },
    {
      id: 't1',
      type: 'table',
      data: {
        withHeadings: true,
        content: [
          ['A', 'B'],
          ['1', '2'],
        ],
        caption: 'Úpony',
      },
    },
    { id: 'q1', type: 'quote', data: { text: 'Citát', caption: 'Autor' } },
    { id: 'c1', type: 'code', data: { code: 'x < y' } },
  ],
};
const models = [
  {
    id: 'femur',
    name: 'Stehenní kost',
    model: { id: 'f1' },
    otherTextures: [
      {
        id: 'mask',
        areas: [
          { areaId: 'a-choch', color: '#ff0000', name: 'Velký chocholík' },
          { areaId: 'a-neck', color: '#00ff00', name: 'Krček' },
        ],
      },
    ],
  },
];
const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 1,
  state: 'published',
  mainModelId: 'femur',
  modelIds: ['femur'],
  subchapterModels: [],
  content,
};

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'https://app');
      const body = url.pathname === '/api/models/batch' ? models : chapter;
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0));
  await import('../../src/reader/ChapterReader');
});
afterEach(() => cleanup());

/** Every step's text as markup, in order (hidden or not). */
const stepTexts = () =>
  [...document.querySelectorAll('section[data-step-content]')].map(
    (s) => `${s.getAttribute('data-step-content')}:${s.innerHTML}`,
  );

// The first render is cold code (hundreds of ms on a fast machine, seconds on a 2-core CI runner): done once here
// (own hook timeout 60 s), so the first test's timeout measures the page.
beforeAll(async () => {
  // Waits here may take seconds on a cold CI runner; the warm-up asserts nothing about speed.
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    await screen.findByText('scene femur');
    cleanup();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);

describe('Náhled pro studenty', () => {
  it('renders every step with the same DOM as the reader', async () => {
    render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    await screen.findByText('scene femur');
    await waitFor(() => expect(document.querySelector('section[data-step-content] button')).not.toBeNull());
    const reader = stepTexts();
    cleanup();

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <StudentPreview
            name="Stehenní kost"
            description=""
            content={content}
            mainModelId="femur"
            subchapterModels={{}}
            models={models as Model[]}
            onClose={closed}
          />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await screen.findByText('scene femur');
    await waitFor(() => expect(document.querySelector('section[data-step-content] button')).not.toBeNull());
    expect(stepTexts()).toEqual(reader);
    expect(reader).toHaveLength(3);
  });

  it('moves between subchapters inside the preview', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <StudentPreview
            name="Stehenní kost"
            description="Popis"
            content={content}
            mainModelId="femur"
            subchapterModels={{}}
            models={models as Model[]}
            onClose={closed}
          />
        </MemoryRouter>
      </I18nextProvider>,
    );
    const visible = () => document.querySelector('section[data-step-content]:not([hidden])')!.textContent;
    expect(visible()).toContain('Úvod');
    await userEvent.setup().click(screen.getByRole('button', { name: '2. Tělo' }));
    expect(visible()).toContain('Citát');
  });

  // #234: an internal link of the chapter text goes through the router, like in the reader (no page load).
  it('has the reader’s layout: the scene can be enlarged (#613)', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <StudentPreview
            name="Stehenní kost"
            description="Popis"
            content={content}
            mainModelId="femur"
            subchapterModels={{}}
            models={models as Model[]}
            onClose={closed}
          />
        </MemoryRouter>
      </I18nextProvider>,
    );
    const user = userEvent.setup();
    const enlarge = () => screen.queryByRole('button', { name: i18n.t('chapters:reader.model.enlarge') });
    // The introduction has the chapter's main model.
    await screen.findByText('scene femur');
    await user.click(enlarge()!);
    expect(screen.getByRole('button', { name: i18n.t('chapters:reader.model.back') })).toBeTruthy();
  });

  it('opens an internal link through the router, and leaves other origins and modified clicks to the browser', async () => {
    const linked: ChapterContent = {
      blocks: [
        {
          id: 'p1',
          type: 'paragraph',
          data: {
            text: '<a href="/chapters/c2">vnitřní</a> <a href="https://example.org">cizí</a> <a href="http:evil.example/x">bez lomítek</a>',
          },
        },
      ],
    };
    const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/chapters/c1/edit']}>
          <StudentPreview
            name="Kapitola"
            description=""
            content={linked}
            mainModelId={null}
            subchapterModels={{}}
            models={[]}
            onClose={closed}
          />
          <Where />
        </MemoryRouter>
      </I18nextProvider>,
    );
    const user = userEvent.setup();
    // jsdom does not navigate; the browser's own handling is only recorded here.
    const nativeClicks: boolean[] = [];
    document.addEventListener('click', (event) => (nativeClicks.push(!event.defaultPrevented), event.preventDefault()));
    await user.click(screen.getByRole('link', { name: 'cizí' }));
    await user.click(screen.getByRole('link', { name: 'bez lomítek' }));
    expect(screen.getByTestId('where').textContent).toBe('/chapters/c1/edit');
    const inner = screen.getByRole('link', { name: 'vnitřní' });
    await user.keyboard('{Control>}');
    await user.click(inner);
    await user.keyboard('{/Control}');
    expect(screen.getByTestId('where').textContent).toBe('/chapters/c1/edit');
    expect(nativeClicks).toEqual([true, true, true]); // other origin, http:host and the Ctrl-click: left to the browser
    await user.click(inner);
    expect(screen.getByTestId('where').textContent).toBe('/chapters/c2');
  });
});

describe('Náhled pro studenty: the main area (#615)', () => {
  it('turns the model to the main area of the step shown', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <StudentPreview
            name="Stehenní kost"
            description=""
            content={content}
            mainModelId="femur"
            subchapterModels={{}}
            mainAreas={{ s2: { textureId: 'mask', areaId: 'a-choch' } }}
            models={models as Model[]}
            onClose={closed}
          />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await screen.findByText('scene femur');
    expect(highlightArea).not.toHaveBeenCalled();
    const steps = screen.getAllByRole('button').filter((b) => b.closest('nav ol'));
    await userEvent.setup().click(steps[2]!);
    await waitFor(() => expect(highlightArea).toHaveBeenCalledWith('femur', 'mask', '#ff0000'));
  });

  const preview = (areaId: string) => (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <StudentPreview
          name="Stehenní kost"
          description=""
          content={content}
          mainModelId="femur"
          subchapterModels={{}}
          mainAreas={{ s2: { textureId: 'mask', areaId } }}
          models={models as Model[]}
          onClose={closed}
        />
      </MemoryRouter>
    </I18nextProvider>
  );
  const step = async (index: number) =>
    userEvent.setup().click(screen.getAllByRole('button').filter((b) => b.closest('nav ol'))[index]!);

  it('a step opened again shows what was chosen there, and only that was chosen', async () => {
    highlightArea.mockClear();
    render(preview('a-choch'));
    await screen.findByText('scene femur');
    await step(2);
    await waitFor(() => expect(highlightArea).toHaveBeenCalledTimes(1));
    act(() => chooseInViewer('#00ff00'));
    await step(0);
    await step(2);
    await waitFor(() => expect(highlightArea).toHaveBeenLastCalledWith('femur', 'mask', '#00ff00'));
  });

  it('what the preview showed by itself is not a choice: a new main area is shown', async () => {
    highlightArea.mockClear();
    const view = render(preview('a-choch'));
    await screen.findByText('scene femur');
    await step(2);
    await waitFor(() => expect(highlightArea).toHaveBeenLastCalledWith('femur', 'mask', '#ff0000'));
    await step(0);
    view.rerender(preview('a-neck'));
    await step(2);
    await waitFor(() => expect(highlightArea).toHaveBeenLastCalledWith('femur', 'mask', '#00ff00'));
  });
});

describe('Náhled pro studenty over the whole window (#994)', () => {
  const show = (props: Partial<StudentPreviewProps> = {}) =>
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/chapters/c1/edit']}>
          <StudentPreview
            name="Stehenní kost"
            description=""
            content={content}
            mainModelId={null}
            subchapterModels={{}}
            models={[]}
            onClose={closed}
            {...props}
          />
        </MemoryRouter>
      </I18nextProvider>,
    );
  const t = (key: string) => i18n.t(`chapters:${key}`);
  const visible = () => document.querySelector('section[data-step-content]:not([hidden])')!.textContent;
  const button = (name: string | RegExp) => screen.getByRole('button', { name });
  const pressEscape = async () => {
    await userEvent.setup().keyboard('{Escape}');
    await act(() => new Promise<void>((done) => setTimeout(done)));
  };

  it('hides the page behind it and gives it back when it goes', () => {
    const view = show();
    expect(view.container.style.display).toBe('none');
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Stehenní kost');
    view.unmount();
    expect(view.container.style.display).toBe('');
    expect(document.querySelector('[data-preview]')).toBeNull();
  });

  it('Escape is not kept by the mark a lazy part left in the hidden page', async () => {
    const view = show();
    // As LazySection leaves it once a menu of the editor's toolbar was opened.
    const left = document.createElement('span');
    left.setAttribute('data-mish-dialog', '');
    view.container.append(left);
    closed.mockClear();
    await pressEscape();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('the strip says that the changes are not saved only while there are some, and leads back', async () => {
    show({ dirty: true });
    const strip = screen.getByRole('region', { name: t('editor.actions.preview') });
    expect(strip.textContent).toContain(t('editor.preview.unsaved'));
    const back = button(t('editor.actions.backToEdit'));
    await waitFor(() => expect(document.activeElement).toBe(back));
    closed.mockClear();
    await userEvent.setup().click(back);
    expect(closed).toHaveBeenCalledOnce();
    cleanup();
    show();
    expect(screen.queryByText(new RegExp(t('editor.preview.unsaved')))).toBeNull();
  });

  it('Escape closes the contents first, then the preview; a dialog keeps its Escape', async () => {
    show();
    closed.mockClear();
    const contents = button(t('reader.toc.open'));
    await userEvent.setup().click(contents);
    await pressEscape();
    expect(contents.getAttribute('aria-expanded')).toBe('false');
    expect(closed).not.toHaveBeenCalled();
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('data-mish-dialog', '');
    await pressEscape();
    expect(closed).not.toHaveBeenCalled();
    dialog.remove();
    await pressEscape();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('has the reader’s contents and "Předchozí / Další", and the keyboard goes to the subchapter shown', async () => {
    show();
    const user = userEvent.setup();
    await user.click(screen.getByText(i18n.t('chapters:reader.nav.next')).closest('button')!);
    expect(visible()).toContain('chocholík');
    await waitFor(() => expect(document.activeElement?.id).toBe('content-s1'));
    await user.click(screen.getByText(i18n.t('chapters:reader.nav.previous')).closest('button')!);
    expect(visible()).toContain('Úvod');
    await user.click(button(t('reader.toc.open')));
    await user.click(
      within(screen.getByRole('list', { name: t('reader.toc.list') })).getByRole('button', { name: /Tělo$/ }),
    );
    expect(visible()).toContain('Citát');
    // No address of its own and nothing read: no links of the steps, no count of what is read.
    expect(document.querySelector('a[data-nav]')).toBeNull();
    expect(document.querySelector('[data-read]')).toBeNull();
  });

  it('a link of the text to its own chapter moves within the preview', async () => {
    const linked: ChapterContent = {
      blocks: [
        { id: 'p1', type: 'paragraph', data: { text: '<a href="/chapters/c1#content-h2">sem</a>' } },
        ...content.blocks.filter((b) => b.id !== 'i1' && b.id !== 'p1'),
      ],
    };
    show({ content: linked, chapterId: 'c1', basePath: '/chapters' });
    // The editor's question about leaving listens there: it must not hear of the press.
    const asked = vi.fn();
    document.addEventListener('click', asked, true);
    onTestFinished(() => document.removeEventListener('click', asked, true));
    await userEvent.setup().click(screen.getByRole('link', { name: 'sem' }));
    expect(visible()).toContain('Krček');
    await waitFor(() => expect(document.activeElement?.id).toBe('content-h2'));
    expect(asked).not.toHaveBeenCalled();
  });

  it('a model still on its way is not said to be unavailable', () => {
    show({ mainModelId: 'femur', modelsLoading: true });
    expect(screen.getByText(t('reader.model.loading'))).toBeTruthy();
    expect(screen.queryByText(t('reader.model.unavailable.title'))).toBeNull();
  });
});
