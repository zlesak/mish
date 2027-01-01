// @vitest-environment jsdom
// MOD-019 (ADR 0007 R63, V11-9): before a file replacement of an existing model is saved, the form asks the server what
// it would break and shows "Uložit změny modelu?" with the quiz questions and chapter links; Zpět k úpravám saves
// nothing, Uložit i tak saves. No impact saves straight away. The real form and generated client over a fake API.
import { act, cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

vi.mock('@mish/api-client', async (original) => {
  const actual = await original<typeof import('@mish/api-client')>();
  let n = 0;
  return {
    ...actual,
    uploadFile: vi.fn(async () => ({ id: `chk${++n}`, kind: 'file-check', state: 'running', created: 'x' })),
    followOperation: vi.fn(async (id: string) => ({
      reason: 'finished',
      operation: { id, kind: 'file-check', state: 'succeeded', created: 'x', result: { uploadId: `u-${id}` } },
    })),
  };
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
const model = {
  id: 'm9',
  name: 'Koule',
  state: 'published',
  processingState: 'ready',
  ownerId: 'alice-sub',
  creatorId: 'alice-sub',
  version: 3,
  model: { id: 'f1', name: 'koule.obj', senseType: 'MODEL', relatedFiles: [] },
};
const NOTHING = { quizzes: [], chapters: [], relinked: [], removed: [], added: [] };
const BROKEN = {
  ...NOTHING,
  quizzes: [
    {
      quizId: 'qz-1',
      name: 'Lebka',
      questions: [
        { questionId: 'q-3', number: 3, reason: 'TEXTURE_REMOVED' },
        { questionId: 'q-5', number: 5, reason: 'AREA_REMOVED' },
      ],
    },
  ],
  chapters: [{ chapterId: 'ch-1', name: null, links: 2 }],
};
/**
 * PV-7: a model whose texture "Oblasti" has three areas with stable ids, and a texture "Svaly" without areas (stored
 * tree as getModel returns it).
 */
const withAreas = {
  ...model,
  id: 'm7',
  name: 'Mozek',
  model: {
    id: 's-obj',
    name: 'mozek.obj',
    senseType: 'MODEL',
    size: 4096,
    relatedFiles: [
      { id: 's-main', name: 'Povrch', senseType: 'MAIN_TEXTURE', size: 2048, relatedFiles: [] },
      {
        id: 's-obl',
        name: 'Oblasti',
        senseType: 'OTHER_TEXTURE',
        size: 1024,
        relatedFiles: [{ id: 's-csv', name: 'Oblasti.csv', senseType: 'CSV_FILE', size: 40 }],
      },
      { id: 's-sv', name: 'Svaly', senseType: 'OTHER_TEXTURE', size: 1024, relatedFiles: [] },
    ],
  },
  mainTexture: { id: 't-main', name: 'Povrch', textureFileId: 's-main', areas: [] },
  otherTextures: [
    {
      id: 't-obl',
      name: 'Oblasti',
      textureFileId: 's-obl',
      csvContent: '#ff0000;Lalok\n#00ff00;Krk\n#0000ff;Čelo\n',
      areas: [
        { areaId: 'a-lal', color: '#ff0000', name: 'Lalok' },
        { areaId: 'a-krk', color: '#00ff00', name: 'Krk' },
        { areaId: 'a-cel', color: '#0000ff', name: 'Čelo' },
      ],
    },
    { id: 't-sv', name: 'Svaly', textureFileId: 's-sv', csvContent: null, areas: [] },
  ],
};
let impactAnswer: () => Response | Promise<Response> = () => json(NOTHING);
/** PV-7: answers of the preview in order (the first opens the dialog, the next ones answer the assignment). */
let impactAnswers: (() => Response)[] = [];
const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (method === 'GET' && url.pathname === '/api/models/m9') return json(model);
  if (method === 'GET' && url.pathname === '/api/models/m7') return json(withAreas);
  if (method === 'POST' && /^\/api\/models\/m[79]\/impact$/.test(url.pathname))
    return (impactAnswers.shift() ?? impactAnswer)();
  const put = /^\/api\/models\/(m[79])$/.exec(url.pathname);
  if (method === 'PUT' && put)
    return json(
      {
        id: 'proc',
        kind: 'model-processing',
        state: 'succeeded',
        created: 'x',
        resource: { type: 'model', id: put[1] },
      },
      202,
    );
  return json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
});
const calls = (method: string, path: string) =>
  api.mock.calls.filter(
    ([u, init]) => (init?.method ?? 'GET') === method && new URL(String(u), 'https://app').pathname === path,
  );

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
  // Cold first render and dialog (React Aria, jsdom) once, under a long timeout, like ModelForm.test.tsx.
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    await Promise.all([import('@mish/ui/dialog'), import('../../src/form/ModelForm')]);
    render(remote(i18n, '/models/m9/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    cleanup();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);
beforeEach(() => {
  api.mockClear();
  impactAnswer = () => json(NOTHING);
  impactAnswers = [];
});
afterEach(() => cleanup());

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`models:${key}`, values);
/** A JPEG the form takes; `side` as its header says it. */
const jpg = (side = 64) =>
  new File(
    [
      Uint8Array.from([
        0xff,
        0xd8,
        0xff,
        0xe0,
        0x00,
        0x04,
        0x00,
        0x00,
        0xff,
        0xc0,
        0x00,
        0x0b,
        0x08,
        side >> 8,
        side & 255,
        side >> 8,
        side & 255,
        0x01,
        0x01,
        0x11,
        0x00,
        0xff,
        0xda,
        0x00,
        0x08,
        0x01,
        0x01,
        0x00,
        0x00,
        0x3f,
        0x00,
        0x12,
        0xff,
        0xd9,
      ]),
    ],
    'nova.jpg',
  );
const obj = () => new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'], 'nova.obj');

async function replaceFiles(id = 'm9') {
  const user = userEvent.setup();
  render(remote(i18n, `/models/${id}/edit`));
  await screen.findByRole('textbox', { name: t('form.name') });
  await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, obj());
  // #244: the stored model file stays until replaced explicitly – the second model file asks first.
  await user.click(await screen.findByRole('button', { name: t('conflict.replace') }));
  await screen.findByText(t('file.status.clean'));
  return user;
}

describe('MOD-019 impact dialog in the model form', () => {
  it('MOD-019: an impact opens "Uložit změny modelu?" with the questions and links; Zpět k úpravám saves nothing', async () => {
    impactAnswer = () => json(BROKEN);
    const user = await replaceFiles();
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('form.impact.title') });
    // The preview got the proposed tree (the same one the save would send).
    const sent = JSON.parse(String(calls('POST', '/api/models/m9/impact')[0]![1]!.body)) as {
      files: { uploadId: string; fileSenseType: string };
    };
    expect(sent.files).toMatchObject({ uploadId: 'u-chk1', fileSenseType: 'MODEL' });
    expect(dialog.textContent).toContain(t('form.impact.questions', { count: 2, quizzes: 1 }));
    expect(dialog.textContent).toContain(t('form.impact.links', { count: 2, chapters: 1 }));
    expect(dialog.textContent).toContain(t('form.impact.questionNumbers', { count: 2, numbers: '3, 5' }));
    expect(dialog.textContent).toContain(t('form.impact.textureIds'));
    expect(dialog.textContent).toContain(t('form.impact.after'));
    const quizLink = within(dialog).getByRole('link', { name: new RegExp(`^Lebka`) });
    expect(quizLink.getAttribute('href')).toBe('/quizzes/qz-1/edit');
    expect(quizLink.getAttribute('target')).toBe('_blank');
    const chapterLink = within(dialog).getByRole('link', {
      name: new RegExp(t('detail.usage.unnamedChapter', { id: 'ch-1' }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    });
    expect(chapterLink.getAttribute('href')).toBe('/chapters/ch-1/edit');
    await user.click(within(dialog).getByRole('button', { name: t('form.impact.back') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls('PUT', '/api/models/m9')).toHaveLength(0);
    // The form keeps the uploaded file for another try.
    expect(screen.getAllByText('nova.obj').length).toBeGreaterThan(0);
  });

  it('#715: leaving during the check asks as during a save, and the question gives way to the impact', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    impactAnswer = async () => {
      await held;
      return json(BROKEN);
    };
    const user = await replaceFiles();
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    await user.click(screen.getByRole('link', { name: t('page.title') }));
    await screen.findByRole('alertdialog', { name: i18n.t('common:save.leave.title') });
    release();
    await screen.findByRole('alertdialog', { name: t('form.impact.title') });
    // `hidden`: a dialog under another one is out of reach for a role query otherwise.
    expect(screen.getAllByRole('alertdialog', { hidden: true })).toHaveLength(1);
  });

  it('#732: a file picked while the impact is asked: the save waits for it and asks again with it', async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    impactAnswer = async () => {
      await held;
      return json(BROKEN);
    };
    const user = await replaceFiles();
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    await waitFor(() => expect(calls('POST', '/api/models/m9/impact')).toHaveLength(1));
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, jpg());
    impactAnswer = () => json(BROKEN);
    await act(async () => answer());
    const dialog = await screen.findByRole('alertdialog', { name: t('form.impact.title') });
    expect(calls('POST', '/api/models/m9/impact')).toHaveLength(2);
    expect(String(calls('POST', '/api/models/m9/impact')[1]![1]!.body)).toContain('MAIN_TEXTURE');
    expect(calls('PUT', '/api/models/m9')).toHaveLength(0);
    expect(dialog).toBeTruthy();
  });

  it('#732: the same without a question to ask: what is sent holds the picked file', async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    impactAnswer = async () => {
      await held;
      return json(NOTHING);
    };
    const user = await replaceFiles();
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    await waitFor(() => expect(calls('POST', '/api/models/m9/impact')).toHaveLength(1));
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, jpg());
    impactAnswer = () => json(NOTHING);
    await act(async () => answer());
    await waitFor(() => expect(calls('PUT', '/api/models/m9')).toHaveLength(1));
    expect(String(calls('PUT', '/api/models/m9')[0]![1]!.body)).toContain('MAIN_TEXTURE');
  });

  /** "Uložit" or "Publikovat" pressed, and a file picked while the impact is asked. */
  async function pickDuring(button: string, file: File) {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    impactAnswer = async () => {
      await held;
      return json(NOTHING);
    };
    const user = await replaceFiles();
    await user.click(screen.getByRole('button', { name: t(button) }));
    const warnings = screen.queryByRole('alertdialog', { name: t('form.warningsDialog.title') });
    if (warnings) await user.click(within(warnings).getByRole('button', { name: t('form.warningsDialog.publish') }));
    await waitFor(() => expect(calls('POST', '/api/models/m9/impact')).toHaveLength(1));
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, file);
    impactAnswer = () => json(NOTHING);
    await act(async () => answer());
  }

  it('#732: a picked file that is refused: nothing is saved, the check says why and the keyboard goes to it', async () => {
    await pickDuring('form.save', new File(['x'], 'spatny.jpg'));
    await waitFor(() => expect(document.activeElement?.textContent).toContain('spatny.jpg'));
    expect(calls('PUT', '/api/models/m9')).toHaveLength(0);
    expect(screen.getAllByRole('status').some((s) => /chyb/.test(s.textContent!))).toBe(true);
  });

  it('#732: a publish that waited for a file asks about the warning the file brought', async () => {
    // Only a draft is published (NAV-028).
    const real = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) =>
      (init?.method ?? 'GET') === 'GET' && String(input).endsWith('/api/models/m9')
        ? json({ ...model, state: 'draft' })
        : real(input, init),
    );
    await pickDuring('form.publish', jpg(9000));
    api.mockImplementation(real);
    await screen.findByRole('alertdialog', { name: t('form.warningsDialog.title') });
    expect(calls('PUT', '/api/models/m9')).toHaveLength(0);
  });

  it.each(['Escape', 'form.impact.back'])(
    '#703: after %s the focus returns to the pressed button, which was disabled while the form asked',
    async (how) => {
      impactAnswer = () => json(BROKEN);
      const user = await replaceFiles();
      const save = screen.getByRole('button', { name: t('form.save') });
      const answer = impactAnswer;
      let release = () => undefined as void;
      const held = new Promise<void>((resolve) => {
        release = () => resolve();
      });
      impactAnswer = async () => {
        await held;
        return answer();
      };
      await user.click(save);
      // A browser drops the focus of a button that gets disabled; jsdom keeps it.
      (document.activeElement as HTMLElement).blur();
      release();
      const dialog = await screen.findByRole('alertdialog', { name: t('form.impact.title') });
      if (how === 'Escape') await user.keyboard('{Escape}');
      else await user.click(within(dialog).getByRole('button', { name: t(how) }));
      await waitFor(() => expect(document.activeElement).toBe(save));
    },
  );

  it('MOD-019 (DEVCR NIT-4): only chapter links affected → no text about questions and attempts', async () => {
    impactAnswer = () => json({ ...NOTHING, chapters: [{ chapterId: 'ch-1', name: 'Mozek', links: 1 }] });
    const user = await replaceFiles();
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('form.impact.title') });
    expect(dialog.textContent).toContain(t('form.impact.links', { count: 1, chapters: 1 }));
    expect(dialog.textContent).not.toContain(t('form.impact.after'));
    expect(dialog.textContent).not.toContain(t('form.impact.textureIds'));
  });

  it('MOD-019: Uložit i tak saves the replacement', async () => {
    impactAnswer = () => json(BROKEN);
    const user = await replaceFiles();
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('form.impact.title') });
    await user.click(within(dialog).getByRole('button', { name: t('form.impact.save') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    const put = JSON.parse(String(calls('PUT', '/api/models/m9')[0]![1]!.body)) as { files?: unknown; version: number };
    expect(put).toMatchObject({ version: 3, files: { fileSenseType: 'MODEL' } });
  });

  it('MOD-019: no impact saves straight away, without a dialog', async () => {
    const user = await replaceFiles();
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(calls('POST', '/api/models/m9/impact')).toHaveLength(1);
    expect(calls('PUT', '/api/models/m9')).toHaveLength(1);
  });

  it('MOD-019: a metadata-only change does not ask for the impact', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    const name = await screen.findByRole('textbox', { name: t('form.name') });
    await user.type(name, ' 2');
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m9'));
    expect(calls('POST', '/api/models/m9/impact')).toHaveLength(0);
  });

  it('MOD-019: a failed preview saves nothing and says why', async () => {
    impactAnswer = () => json({ type: 'x', title: 'x', status: 500, code: 'INTERNAL_ERROR' }, 500);
    const user = await replaceFiles();
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    expect(await screen.findByText(t('form.saveFailed'))).toBeTruthy();
    expect(calls('PUT', '/api/models/m9')).toHaveLength(0);
  });
});

describe('PV-7: relinked and removed areas in the impact dialog (MOD-031, MOD-032, ADR 0009 R88)', () => {
  const relinked = (areaId: string, ...changes: string[]) => ({ textureId: 't-obl', areaId, changes });
  const body = <T,>(call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)) as T;
  async function openDialog() {
    const user = await replaceFiles('m7');
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('form.impact.title') });
    return { user, dialog };
  }
  const section = (dialog: HTMLElement, title: string) => within(dialog).getByRole('region', { name: title });

  it('MOD-032 (S5): a recolour opens the dialog and lists the area as relinked; a new texture file alone is one count line (NIT-3)', async () => {
    impactAnswer = () =>
      json({
        ...NOTHING,
        relinked: [relinked('a-lal', 'color', 'texture'), relinked('a-krk', 'texture'), relinked('a-cel', 'texture')],
      });
    const { dialog } = await openDialog();
    const region = section(dialog, t('form.impact.relinked.title'));
    const changes = [t('form.impact.relinked.color'), t('form.impact.relinked.texture')].join(', ');
    expect(
      within(region)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([t('form.impact.relinked.item', { name: 'Lalok', texture: 'Oblasti', changes })]);
    expect(region.textContent).toContain(t('form.impact.relinked.textureOnly', { count: 2 }));
    expect(region.textContent).not.toContain('Krk');
    // Nothing is broken: no sentence about questions, links or attempts, no removed areas, no main-texture warning.
    expect(dialog.textContent).not.toContain(t('form.impact.after'));
    expect(within(dialog).queryByRole('region', { name: t('form.impact.removed.title') })).toBeNull();
    expect(dialog.textContent).not.toContain(t('form.impact.mainTexture'));
  });

  it('NIT-3: areas relinked by a new texture file only save straight away, without a dialog', async () => {
    impactAnswer = () => json({ ...NOTHING, relinked: [relinked('a-lal', 'texture'), relinked('a-krk', 'texture')] });
    const user = await replaceFiles('m7');
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/models/m7'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls('PUT', '/api/models/m7')).toHaveLength(1);
  });

  it('MOD-031: a removed area assigned to a new area of the same texture: the preview is asked again and the save sends areaMapping', async () => {
    impactAnswers = [
      () =>
        json({
          ...NOTHING,
          quizzes: [
            { quizId: 'qz-1', name: 'Lebka', questions: [{ questionId: 'q-3', number: 3, reason: 'AREA_REMOVED' }] },
          ],
          removed: [
            { textureId: 't-obl', areaId: 'a-lal', name: 'Lalok' },
            { textureId: 't-obl', areaId: 'a-cel', name: 'Čelo' },
          ],
          added: [
            { textureId: 't-obl', color: '#ffffff', name: 'Přední lalok' },
            { textureId: 't-other', color: '#123456', name: 'Jiná textura' },
          ],
        }),
      // with the assignment: Lalok keeps its id, the question stays valid
      () =>
        json({
          ...NOTHING,
          relinked: [relinked('a-lal', 'color', 'name', 'texture')],
          removed: [{ textureId: 't-obl', areaId: 'a-cel', name: 'Čelo' }],
        }),
    ];
    const { user, dialog } = await openDialog();
    expect(dialog.textContent).toContain(t('form.impact.questions', { count: 1, quizzes: 1 }));
    const region = section(dialog, t('form.impact.removed.title'));
    const lalok = within(region).getByRole('combobox', {
      name: `${t('form.impact.removed.area', { name: 'Lalok', texture: 'Oblasti' })} – ${t('form.impact.removed.assign')}`,
    }) as HTMLSelectElement;
    // Only the new areas of the same texture are offered.
    expect([...lalok.options].map((o) => o.textContent)).toEqual([t('form.impact.removed.keep'), 'Přední lalok']);
    await user.selectOptions(lalok, '#ffffff');
    await waitFor(() => expect(calls('POST', '/api/models/m7/impact')).toHaveLength(2));
    expect(body<{ areaMapping: unknown }>(calls('POST', '/api/models/m7/impact')[1]!).areaMapping).toEqual([
      { fromAreaId: 'a-lal', toColor: '#ffffff' },
    ]);
    // The lists follow the preview with the assignment: the quiz is no longer broken.
    await waitFor(() => expect(within(dialog).queryByRole('link', { name: /^Lebka/ })).toBeNull());
    expect(dialog.textContent).not.toContain(t('form.impact.after'));
    // The mapped area is listed once (at its removed row), and its target cannot be taken twice.
    expect(within(dialog).queryByRole('region', { name: t('form.impact.relinked.title') })).toBeNull();
    const celo = within(region).getByRole('combobox', { name: new RegExp(`^Čelo`) }) as HTMLSelectElement;
    expect([...celo.options].find((o) => o.value === '#ffffff')!.disabled).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: t('form.impact.save') }));
    await waitFor(() => expect(calls('PUT', '/api/models/m7')).toHaveLength(1));
    const put = body<{ areaMapping?: unknown; files?: unknown }>(calls('PUT', '/api/models/m7')[0]!);
    expect(put.areaMapping).toEqual([{ fromAreaId: 'a-lal', toColor: '#ffffff' }]);
    expect(put.files).toBeTruthy();
  });

  it('MOD-031: an assignment taken back is not sent; a removed area without a target says why', async () => {
    impactAnswer = () =>
      json({
        ...NOTHING,
        removed: [
          { textureId: 't-obl', areaId: 'a-lal', name: 'Lalok' },
          { textureId: 't-sv', areaId: 'a-sv', name: 'Biceps' },
        ],
        added: [{ textureId: 't-obl', color: '#ffffff', name: 'Přední lalok' }],
      });
    const { user, dialog } = await openDialog();
    const region = section(dialog, t('form.impact.removed.title'));
    expect(region.textContent).toContain(
      `${t('form.impact.removed.area', { name: 'Biceps', texture: 'Svaly' })}: ${t('form.impact.removed.noTarget')}`,
    );
    const lalok = within(region).getByRole('combobox');
    await user.selectOptions(lalok, '#ffffff');
    await user.selectOptions(lalok, '');
    await waitFor(() => expect(calls('POST', '/api/models/m7/impact')).toHaveLength(3));
    await user.click(within(dialog).getByRole('button', { name: t('form.impact.save') }));
    await waitFor(() => expect(calls('PUT', '/api/models/m7')).toHaveLength(1));
    expect(body<Record<string, unknown>>(calls('PUT', '/api/models/m7')[0]!)).not.toHaveProperty('areaMapping');
  });

  it('MINOR-4: a failed preview with the assignment keeps the lists, says so, and the save still sends the assignment', async () => {
    impactAnswers = [
      () =>
        json({
          ...NOTHING,
          removed: [{ textureId: 't-obl', areaId: 'a-lal', name: 'Lalok' }],
          added: [{ textureId: 't-obl', color: '#ffffff', name: 'Přední lalok' }],
        }),
      () => json({ type: 'x', title: 'x', status: 429, code: 'RATE_LIMITED' }, 429),
    ];
    const { user, dialog } = await openDialog();
    await user.selectOptions(within(dialog).getByRole('combobox'), '#ffffff');
    expect(await within(dialog).findByText(t('form.impact.recheckFailed'))).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: t('form.impact.save') }));
    await waitFor(() => expect(calls('PUT', '/api/models/m7')).toHaveLength(1));
    expect(body<{ areaMapping: unknown }>(calls('PUT', '/api/models/m7')[0]!).areaMapping).toEqual([
      { fromAreaId: 'a-lal', toColor: '#ffffff' },
    ]);
  });

  it('DEVCR-PV-6 MINOR-3: making another texture the main one warns that its questions and links break', async () => {
    impactAnswer = () =>
      json({
        ...NOTHING,
        quizzes: [
          { quizId: 'qz-1', name: 'Svaly', questions: [{ questionId: 'q-1', number: 1, reason: 'TEXTURE_REMOVED' }] },
        ],
      });
    const user = userEvent.setup();
    render(remote(i18n, '/models/m7/edit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    await user.click(screen.getByRole('radio', { name: `${t('file.mainChoice')} Svaly` }));
    await user.click(screen.getByRole('button', { name: t('form.save') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('form.impact.title') });
    expect(dialog.textContent).toContain(t('form.impact.mainTexture'));
    expect(dialog.textContent).toContain(t('form.impact.textureIds'));
  });
});
