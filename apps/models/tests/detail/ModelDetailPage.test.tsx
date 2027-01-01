// @vitest-environment jsdom
// The detail as its owner sees it (DEVCR-M2-7 MAJOR 3): actions, the version-conflict dialog and unpublishing with
// its impact, against a fake API (fetch). The 3D viewer is replaced: it is @mish/3d-viewer's own business.
import { act, cleanup, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import type { I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { fakeAuth, tokensFor } from '../auth';
import { goTo, loadI18n, remote, shellQueryClient } from '../render';
import { fakeApi, json } from '../fakeApi';
import { heldWrites } from '../heldWrites';

vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));
vi.mock('@mish/3d-viewer', () => ({ ModelViewer: () => null, fromModelDetail: () => null }));

const draft = { id: 'm1', name: 'Koule', state: 'draft', processingState: 'ready', ownerId: 'alice-sub', version: 3 };
const published = { ...draft, id: 'm2', name: 'Pánev', state: 'published' };
const usage = { chapters: [{ id: 'c1', name: 'Mozek', state: 'published' }], quizzes: [], hiddenQuizzes: 0 };
const withQuiz = { ...published, id: 'm4', name: 'Femur' };
const quizUsage = {
  chapters: [],
  quizzes: [
    { id: 'q1', name: 'Kosti stehna' },
    { id: 'q2', name: null },
  ],
  hiddenQuizzes: 0,
};
const warned = {
  ...draft,
  id: 'm3',
  name: 'Lebka',
  conversionWarning: { code: 'MODEL_CONVERSION_FAILED', params: { reason: 'RESOURCE_LIMIT', fileName: 'lebka.obj' } },
};
const problem = { type: 'about:blank', title: 'x', status: 422 };
const notReplaced = {
  ...draft,
  id: 'm6',
  name: 'Lopatka',
  replacementError: { ...problem, code: 'CSV_INVALID', params: { fileName: 'oblasti.csv', lines: [2] } },
};
const replacingAgain = { ...notReplaced, id: 'm7', processingState: 'processing', processingOperationId: 'op-7' };
// An administrator replaces the files: the owner may not read that operation (OPS-003).
const byAdmin = { ...draft, id: 'm8', name: 'Klíček', processingState: 'processing', processingOperationId: 'op-8' };
let byAdminNow: Record<string, unknown> = byAdmin;
const conflict = () =>
  json(
    {
      type: '/problems/stale-update',
      title: 'x',
      status: 409,
      code: 'VERSION_CONFLICT',
      params: { currentVersion: 4, savedByName: 'Dana' },
    },
    409,
  );
const { api, calls } = fakeApi({
  'GET /api/models/m1': () => json(draft),
  'GET /api/models/m1/usage': () => json({ chapters: [], quizzes: [], hiddenQuizzes: 0 }),
  'POST /api/models/m1/publish': conflict,
  'GET /api/models/m3': () => json(warned),
  'GET /api/models/m3/usage': () => json({ chapters: [], quizzes: [], hiddenQuizzes: 0 }),
  'GET /api/models/m4': () => json(withQuiz),
  'GET /api/models/m4/usage': () => json(quizUsage),
  'POST /api/models/m4/unpublish': () => json({ ...withQuiz, state: 'draft', version: 4 }),
  'GET /api/models/m5': () => json({ ...published, id: 'm5', name: 'Žebro' }),
  'GET /api/models/m5/usage': () =>
    json({ chapters: [], quizzes: [{ id: 'q1', name: 'Kosti stehna' }], hiddenQuizzes: 2 }),
  'GET /api/models/m2': () => json(published),
  'GET /api/models/m2/usage': () => json(usage),
  'POST /api/models/m2/unpublish': () => json({ ...published, state: 'draft', version: 4 }),
  'GET /api/models/m6': () => json(notReplaced),
  'GET /api/models/m6/usage': () => json({ chapters: [], quizzes: [], hiddenQuizzes: 0 }),
  'GET /api/models/m7': () => json(replacingAgain),
  'GET /api/models/m7/usage': () => json({ chapters: [], quizzes: [], hiddenQuizzes: 0 }),
  'GET /api/models/m8': () => json(byAdminNow),
  'GET /api/models/m8/usage': () => json({ chapters: [], quizzes: [], hiddenQuizzes: 0 }),
  // Never answers: the detail stays in its loading state.
  'GET /api/models/pending': (() => new Promise<Response>(() => {})) as unknown as () => Response,
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
});
afterEach(() => cleanup());
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`models:${key}`, values);

// M2-14 perf (CLS <= 0.1, nfr.md): signed in, the detail's loading state was 4 skeleton rows; when the model arrived the
// 4:3 scene pushed the footer out of the viewport (CLS 0.12–0.16 on the reference network). The loading state now holds
// the scene's place already.
describe('model detail while loading', () => {
  it('holds the place of the scene before the model arrives, so the page below does not jump', async () => {
    const { container } = render(remote(i18n, '/models/pending'));
    await screen.findByText(t('detail.loading'));
    expect(container.querySelectorAll('[data-scene-slot]')).toHaveLength(1);
  });
});

describe('model detail for its owner', () => {
  it('#613: a model without a file has no scene, its actions and texts stand alone', async () => {
    render(remote(i18n, '/models/m1'));
    await screen.findByRole('heading', { level: 1, name: 'Koule' });
    expect(screen.queryByRole('region', { name: t('detail.scene') })).toBeNull();
    expect(screen.getByRole('button', { name: t('detail.publish') })).toBeDefined();
  });

  it('a draft says beside "Publikovat" that everybody signed in will see it', async () => {
    render(remote(i18n, '/models/m1'));
    const button = await screen.findByRole('button', { name: t('detail.publish') });
    expect(screen.getByText(t('whoSees')).id).toBe(button.getAttribute('aria-describedby'));
  });

  it('a published model says nothing about who will see it', async () => {
    render(remote(i18n, '/models/m2'));
    await screen.findByRole('button', { name: t('detail.unpublish') });
    expect(screen.queryByText(t('whoSees'))).toBeNull();
  });

  it('M3-3: the conversion warning of the last processing is shown to the owner, with the file and the reason', async () => {
    render(remote(i18n, '/models/m3'));
    expect(await screen.findByText(t('detail.conversionWarning'))).toBeTruthy();
    expect(screen.getByText(/lebka\.obj/)).toBeTruthy();
    expect(screen.getByText(/příliš velký/)).toBeTruthy();
  });

  it('M3-3: no warning when the processing left none', async () => {
    render(remote(i18n, '/models/m1'));
    await screen.findByRole('button', { name: t('detail.publish') });
    expect(screen.queryByText(t('detail.conversionWarning'))).toBeNull();
  });

  it('#586: after a failed replacement says that the old files are in use, why, and where to upload again', async () => {
    render(remote(i18n, '/models/m6'));
    expect(await screen.findByText(t('detail.replacementFailed'))).toBeTruthy();
    expect(screen.getByText(new RegExp(t('detail.replacementKept')))).toBeTruthy();
    expect(screen.getByText(/oblasti\.csv/)).toBeTruthy();
    expect(screen.getByRole('link', { name: t('detail.uploadAgain') }).getAttribute('href')).toBe('/models/m6/edit');
  });

  it('#586: no such notice without a failure, nor while the next replacement is being processed', async () => {
    render(remote(i18n, '/models/m1'));
    await screen.findByRole('button', { name: t('detail.publish') });
    expect(screen.queryByText(t('detail.replacementFailed'))).toBeNull();
    cleanup();
    render(remote(i18n, '/models/m7'));
    expect(await screen.findByText(t('detail.processing'))).toBeTruthy();
    expect(screen.queryByText(t('detail.replacementFailed'))).toBeNull();
  });

  it('the owner (a teacher) has no "Změnit vlastníka": it is the administrator\'s action (#113)', async () => {
    render(remote(i18n, '/models/m1'));
    await screen.findByRole('button', { name: t('detail.publish') });
    expect(screen.queryByRole('button', { name: t('owner.button') })).toBeNull();
  });

  it('#559: after "Publikovat" the page shows the answer while it reads the model again', async () => {
    let published = false;
    const usual = api.getMockImplementation()!;
    onTestFinished(() => void api.mockImplementation(usual));
    api.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      if (path === '/api/models/m3/publish') {
        published = true;
        return json({ ...warned, state: 'published', version: (warned.version ?? 1) + 1 });
      }
      if (path === '/api/models/m3' && published) return new Promise<Response>(() => undefined);
      return usual(input, init);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/models/m3'));
    await user.click(await screen.findByRole('button', { name: t('detail.publish') }));
    expect(await screen.findByRole('button', { name: t('detail.unpublish') })).toBeTruthy();
  });

  it('a stale version opens "Model mezitím upravil někdo jiný"; reloading fetches the current model', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m1'));
    await user.click(await screen.findByRole('button', { name: t('detail.publish') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('conflict.title') });
    const before = calls('GET', '/api/models/m1');
    expect(dialog.textContent).toContain('Dana');
    await user.click(within(dialog).getByRole('button', { name: t('conflict.reload') }));
    await waitFor(() => expect(calls('GET', '/api/models/m1')).toBeGreaterThan(before));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('unpublishing names the chapters that use the model (impact, R27), then unpublishes', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m2'));
    expect(await screen.findByRole('heading', { name: t('detail.usage.title') })).toBeTruthy();
    await screen.findByRole('link', { name: 'Mozek' });
    await user.click(screen.getByRole('button', { name: t('detail.unpublish') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('detail.unpublishDialog.title') });
    expect(within(dialog).getByText('Mozek')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: t('detail.unpublishDialog.confirm') }));
    await waitFor(() => expect(calls('POST', '/api/models/m2/unpublish')).toBe(1));
  });

  it('M3-10: "Kde se model používá" lists the quizzes with a link each; a quiz without a name gets its id', async () => {
    render(remote(i18n, '/models/m4'));
    const link = await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(link.getAttribute('href')).toBe('/quizzes/q1');
    expect(screen.getByRole('link', { name: t('detail.usage.unnamedQuiz', { id: 'q2' }) }).getAttribute('href')).toBe(
      '/quizzes/q2',
    );
    expect(screen.queryByText(t('detail.usage.none'))).toBeNull();
  });

  it('M3-12: quizzes the reader may not see are counted in a sentence, without names (hiddenQuizzes, model.yaml)', async () => {
    render(remote(i18n, '/models/m5'));
    expect(await screen.findByText(t('detail.usage.hidden', { count: 2 }))).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Kosti stehna' })).toBeTruthy();
  });

  it('M3-10: unpublishing names the quizzes whose model question stops working (#46), then unpublishes', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m4'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    await user.click(screen.getByRole('button', { name: t('detail.unpublish') }));
    const dialog = await screen.findByRole('alertdialog', { name: t('detail.unpublishDialog.title') });
    expect(within(dialog).getByText(t('detail.unpublishDialog.usedQuizzes', { count: 2 }))).toBeTruthy();
    expect(within(dialog).getByText('Kosti stehna')).toBeTruthy();
    expect(within(dialog).queryByText(t('detail.unpublishDialog.unused'))).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: t('detail.unpublishDialog.confirm') }));
    await waitFor(() => expect(calls('POST', '/api/models/m4/unpublish')).toBe(1));
  });

  it.each([
    ['draft', '/models/m1', ['detail.publish', 'detail.edit', 'detail.owner.button', 'detail.delete']],
    ['published', '/models/m4', ['detail.edit', 'detail.unpublish', 'detail.owner.button', 'detail.delete']],
  ])('NAV-028: a %s model has the main action first and deleting last', async (_state, url, order) => {
    render(remote(i18n, url));
    const row = (await screen.findByRole('button', { name: t('detail.delete') })).parentElement!;
    const words = order.map((key) => t(key));
    const named = [...row.querySelectorAll('a, button')].map((el) => el.textContent ?? '');
    expect(named).toEqual(words.filter((word) => named.includes(word)));
    expect(named.at(-1)).toBe(t('detail.delete'));
    expect(named[0]).toBe(words[0]);
  });

  it('a refused delete names each user of the model once', async () => {
    const real = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) =>
      init?.method === 'DELETE'
        ? json(
            {
              type: 'x',
              title: 'x',
              status: 409,
              code: 'MODEL_IN_USE',
              params: { chapters: [{ id: 'c1', name: 'Mozek' }], quizzes: [] },
            },
            409,
          )
        : real(input, init),
    );
    const user = userEvent.setup();
    render(remote(i18n, '/models/m2'));
    await screen.findByRole('link', { name: 'Mozek' });
    await user.click(screen.getByRole('button', { name: t('detail.delete') }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: t('detail.deleteDialog.confirm') }));
    await within(dialog).findByRole('alert');
    expect(within(dialog).getAllByText('Mozek')).toHaveLength(1);
    expect(dialog.textContent).toContain('používá 1 kapitola.');
  });

  it('M3-10: the delete dialog names the quizzes too', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m4'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    await user.click(screen.getByRole('button', { name: t('detail.delete') }));
    const dialog = await screen.findByRole('alertdialog', { name: /^Smazat model „.+“\?$/ });
    expect(within(dialog).getByText(t('detail.deleteDialog.usedQuizzes', { count: 2 }))).toBeTruthy();
    expect(within(dialog).getByText(t('detail.usage.unnamedQuiz', { id: 'q2' }))).toBeTruthy();
  });
});

describe('#584: a delete that ends after the teacher left', () => {
  it('moves nobody', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const real = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (init?.method !== 'DELETE') return real(input, init);
      await gate;
      return new Response(null, { status: 204 });
    });
    try {
      const user = userEvent.setup();
      // Both details were read before: going to the other one shows it at once, on the same page component.
      render(remote(i18n, '/models/m2'));
      await screen.findByRole('link', { name: 'Mozek' });
      await act(async () => void (await goTo('/models/m1')));
      await screen.findByRole('heading', { level: 1, name: 'Koule' });
      await user.click(await screen.findByRole('button', { name: t('detail.delete') }));
      const dialog = await screen.findByRole('alertdialog', { name: /^Smazat model „.+“\?$/ });
      await user.click(within(dialog).getByRole('button', { name: t('detail.deleteDialog.confirm') }));
      await act(async () => void (await goTo('/models/m2')));
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(screen.getByTestId('where').textContent).toBe('/models/m2');
    } finally {
      api.mockImplementation(real);
    }
  });
});

describe('#616: an action that fails after the teacher left', () => {
  const real = api.getMockImplementation()!;
  afterEach(() => void api.mockImplementation(real));

  it.each([
    { action: 'publish', id: 'm1', name: 'Koule', says: 'notPublished', status: 409 },
    { action: 'publish', id: 'm1', name: 'Koule', says: 'publishUnknown', status: 503 },
    { action: 'unpublish', id: 'm2', name: 'Pánev', says: 'notUnpublished', status: 409 },
    { action: 'unpublish', id: 'm2', name: 'Pánev', says: 'unpublishUnknown', status: 0 },
    { action: 'delete', id: 'm1', name: 'Koule', says: 'notDeleted', status: 409 },
    { action: 'delete', id: 'm1', name: 'Koule', says: 'deleteUnknown', status: 0 },
    { action: 'delete', id: 'm1', name: 'Koule', says: null, status: 401 },
    { action: 'delete', id: 'm1', name: 'Koule', says: 'gone', status: 404 },
    { action: 'publish', id: 'm1', name: 'Koule', says: 'notPublished', status: 404 },
  ])('$action answered $status says $says', async ({ action, id, name, says, status }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    api.mockImplementation(async (input, init) => {
      if ((init?.method ?? 'GET') === 'GET') return real(input, init);
      await gate;
      if (status === 0) throw new TypeError('Failed to fetch');
      return json({ type: 'x', title: 'x', status, code: status === 404 ? 'NOT_FOUND' : 'X' }, status);
    });
    const user = userEvent.setup();
    render(remote(i18n, `/models/${id}`));
    await screen.findByRole('heading', { level: 1, name });
    await user.click(await screen.findByRole('button', { name: t(`detail.${action}`) }));
    if (action !== 'publish') {
      const dialog = await screen.findByRole('alertdialog', { name: t(`detail.${action}Dialog.title`, { name }) });
      await user.click(within(dialog).getByRole('button', { name: t(`detail.${action}Dialog.confirm`) }));
    }
    await act(async () => void (await goTo('/models/m4')));
    vi.mocked(showToast).mockClear();
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(vi.mocked(showToast).mock.calls).toStrictEqual(
      says
        ? [
            [
              {
                tone: 'warning',
                title: says === 'gone' ? i18n.t('errors:NOT_FOUND') : t(`detail.left.${says}`),
                description: name,
              },
            ],
          ]
        : [],
    );
  });

  it('with the page open a refusal shows on it, with no message besides', async () => {
    api.mockImplementation(async (input, init) =>
      (init?.method ?? 'GET') === 'GET'
        ? real(input, init)
        : json({ type: 'x', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403),
    );
    const user = userEvent.setup();
    render(remote(i18n, '/models/m1'));
    vi.mocked(showToast).mockClear();
    await user.click(await screen.findByRole('button', { name: t('detail.publish') }));
    expect(await screen.findByText(i18n.t('errors:NOT_PERMITTED'), { selector: 'p[role="alert"]' })).toBeTruthy();
    expect(showToast).not.toHaveBeenCalled();
  });

  it.each([
    { action: 'publish', id: 'm1', says: 'publishUnknown' },
    { action: 'unpublish', id: 'm2', says: 'unpublishUnknown' },
    { action: 'delete', id: 'm1', says: 'deleteUnknown' },
  ])('#638: $action without an answer, the page open: says the result is not known', async ({ action, id, says }) => {
    api.mockImplementation(async (input, init) => {
      if ((init?.method ?? 'GET') === 'GET') return real(input, init);
      throw new TypeError('Failed to fetch');
    });
    const user = userEvent.setup();
    render(remote(i18n, `/models/${id}`));
    await user.click(await screen.findByRole('button', { name: t(`detail.${action}`) }));
    if (action !== 'publish') {
      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: t(`detail.${action}Dialog.confirm`) }));
    }
    const said = `${t(`detail.left.${says}`)}. ${t('detail.checkState')}`;
    expect(await screen.findByText(said, { selector: '[role="alert"], [role="alert"] p' })).toBeTruthy();
  });
});

describe('#657: a model whose files are being processed, for its owner', () => {
  it('says that it can be published once that ends', async () => {
    const real = api.getMockImplementation()!;
    onTestFinished(() => void api.mockImplementation(real));
    api.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'https://app').pathname;
      if (path === '/api/models/m1')
        return json({ ...draft, processingState: 'processing', processingOperationId: 'op1' });
      if (path.startsWith('/api/operations/')) return new Promise<Response>(() => undefined);
      return real(input, init);
    });
    render(remote(i18n, '/models/m1'));
    expect(await screen.findByText(t('detail.processingText'))).toBeTruthy();
  });
});

describe('model detail while someone else replaces the files', () => {
  beforeEach(() => {
    byAdminNow = byAdmin;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'], shouldAdvanceTime: true });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const reads = () => calls('GET', '/api/models/m8');

  it('reads the model itself at a calm interval until the processing ends', async () => {
    render(remote(i18n, '/models/m8'));
    await screen.findByText(t('detail.processing'));
    await waitFor(() => expect(calls('GET', '/api/operations/op-8/events')).toBe(1));
    const before = reads();
    await wait(5_000);
    expect(reads()).toBe(before);
    byAdminNow = { ...draft, id: 'm8', replacementError: { ...problem, code: 'INTERNAL_ERROR' } };
    await wait(5_000);
    expect(await screen.findByText(t('detail.replacementFailed'))).toBeTruthy();
    expect(screen.queryByText(t('detail.processing'))).toBeNull();
    const after = reads();
    await wait(60_000);
    expect(reads()).toBe(after);
  });

  it('stops reading when the model is deleted meanwhile', async () => {
    render(remote(i18n, '/models/m8', shellQueryClient()));
    await screen.findByText(t('detail.processing'));
    await waitFor(() => expect(calls('GET', '/api/operations/op-8/events')).toBe(1));
    const real = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      const answer = await real(input, init);
      return new URL(String(input), 'https://app').pathname === '/api/models/m8'
        ? json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404)
        : answer;
    });
    try {
      // The refused stream may end a moment after its request: the first read comes within two intervals.
      await wait(20_000);
      expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
      const after = reads();
      await wait(60_000);
      expect(reads()).toBe(after);
    } finally {
      api.mockImplementation(real);
    }
  });

  it('stops reading when the page is left', async () => {
    const view = render(remote(i18n, '/models/m8'));
    await screen.findByText(t('detail.processing'));
    await waitFor(() => expect(calls('GET', '/api/operations/op-8/events')).toBe(1));
    await wait(10_000);
    view.unmount();
    const after = reads();
    await wait(60_000);
    expect(reads()).toBe(after);
  });
});

describe('one request per press, and a refusal is said', () => {
  const pressedTwice = async (button: () => HTMLElement) => {
    const writes = heldWrites();
    fireEvent.click(button());
    fireEvent.click(button());
    await waitFor(() => expect(writes.sent).toHaveLength(1));
    await writes.refuse();
    expect(await screen.findByText(i18n.t('errors:NOT_PERMITTED'))).toBeTruthy();
    expect(writes.sent).toHaveLength(1);
  };
  const inDialog = (name: string) => () => within(screen.getByRole('alertdialog')).getByRole('button', { name });

  it('publishing', async () => {
    render(remote(i18n, '/models/m1'));
    await screen.findByRole('button', { name: t('detail.publish') });
    await pressedTwice(() => screen.getByRole('button', { name: t('detail.publish') }));
  });

  it('unpublishing', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m2'));
    await user.click(await screen.findByRole('button', { name: t('detail.unpublish') }));
    await screen.findByRole('alertdialog');
    await pressedTwice(inDialog(t('detail.unpublishDialog.confirm')));
  });

  it('deleting', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m1'));
    await user.click(await screen.findByRole('button', { name: t('detail.delete') }));
    await screen.findByRole('alertdialog');
    await pressedTwice(inDialog(t('detail.deleteDialog.confirm')));
  });
});

describe('the panel beside the model (#995)', () => {
  it('holds the answers of students too, with a way to them from its top', async () => {
    Element.prototype.scrollIntoView ??= () => {};
    render(remote(i18n, '/models/m4'));
    const heading = await screen.findByRole('heading', { level: 1, name: 'Femur' });
    const links = within(screen.getByRole('navigation', { name: t('detail.jump.label') })).getAllByRole('button');
    expect(links.map((link) => link.textContent)).toEqual([
      t('detail.jump.areas'),
      t('detail.jump.selections'),
      t('detail.usage.title'),
    ]);
    const panel = heading.parentElement!.parentElement!;
    for (const id of ['model-problem-areas', 'model-selections', 'model-usage-part'])
      expect(panel.contains(document.getElementById(id))).toBe(true);
    await userEvent.click(links[0]!);
    expect(document.activeElement).toBe(document.getElementById('model-problem-areas'));
  });
});
