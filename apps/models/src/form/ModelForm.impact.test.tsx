// @vitest-environment jsdom
// MOD-019 (ADR 0007 R63, V11-9): before a file replacement of an existing model is saved, the form asks the server what
// it would break and shows "Uložit změny modelu?" with the quiz questions and chapter links; Zpět k úpravám saves
// nothing, Uložit i tak saves. No impact saves straight away. The real form and generated client over a fake API.
import { cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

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
const BROKEN = {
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
let impactAnswer: () => Response = () => json({ quizzes: [], chapters: [] });
const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (method === 'GET' && url.pathname === '/api/models/m9') return json(model);
  if (method === 'POST' && url.pathname === '/api/models/m9/impact') return impactAnswer();
  if (method === 'PUT' && url.pathname === '/api/models/m9')
    return json(
      { id: 'proc', kind: 'model-processing', state: 'succeeded', created: 'x', resource: { type: 'model', id: 'm9' } },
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
    await Promise.all([import('@mish/ui/dialog'), import('./ModelForm')]);
    render(remote(i18n, '/models/m9/upravit'));
    await screen.findByRole('textbox', { name: t('form.name') });
    cleanup();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);
beforeEach(() => {
  api.mockClear();
  impactAnswer = () => json({ quizzes: [], chapters: [] });
});
afterEach(() => cleanup());

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`models:${key}`, values);
const obj = () => new File(['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'], 'nova.obj');

async function replaceFiles() {
  const user = userEvent.setup();
  render(remote(i18n, '/models/m9/upravit'));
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
    expect(quizLink.getAttribute('href')).toBe('/quizzes/qz-1/upravit');
    expect(quizLink.getAttribute('target')).toBe('_blank');
    const chapterLink = within(dialog).getByRole('link', {
      name: new RegExp(t('detail.usage.unnamedChapter', { id: 'ch-1' }).replace(/[()]/g, '\\$&')),
    });
    expect(chapterLink.getAttribute('href')).toBe('/chapters/ch-1/upravit');
    await user.click(within(dialog).getByRole('button', { name: t('form.impact.back') }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls('PUT', '/api/models/m9')).toHaveLength(0);
    // The form keeps the uploaded file for another try.
    expect(screen.getAllByText('nova.obj').length).toBeGreaterThan(0);
  });

  it('MOD-019 (DEVCR NIT-4): only chapter links affected → no text about questions and attempts', async () => {
    impactAnswer = () => json({ quizzes: [], chapters: [{ chapterId: 'ch-1', name: 'Mozek', links: 1 }] });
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
    render(remote(i18n, '/models/m9/upravit'));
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
