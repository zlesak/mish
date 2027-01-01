// @vitest-environment jsdom
// The detail as a student sees it: no actions and no "Kde se model používá" (model.read-usage is teachers' and admins'
// only; the request would be a 403 and the section would show who uses the model).
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi, onTestFinished } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, shellQueryClient } from '../render';
import { fakeApi, json } from '../fakeApi';

vi.mock('@mish/3d-viewer', () => ({ ModelViewer: () => null, fromModelDetail: () => null }));

const { api, calls } = fakeApi({
  'GET /api/models/m2': () =>
    json({
      id: 'm2',
      name: 'Pánev',
      state: 'published',
      processingState: 'ready',
      ownerId: 'alice-sub',
      version: 1,
      replacementError: { type: 'about:blank', title: 'x', status: 500, code: 'INTERNAL_ERROR' },
      conversionWarning: { code: 'MODEL_CONVERSION_FAILED', params: { reason: 'TIMEOUT', fileName: 'panev.obj' } },
    }),
  'GET /api/models/m6': () =>
    json({
      id: 'm6',
      name: 'Femur',
      state: 'published',
      processingState: 'processing',
      processingOperationId: 'op1',
      ownerId: 'alice-sub',
      version: 2,
    }),
  'GET /api/operations/op1': (() => new Promise<Response>(() => undefined)) as unknown as () => Response,
  // The server lists only the chapters the reader may open.
  'GET /api/chapters': () => json({ elements: [{ id: 'c1', name: 'Kyčel' }], total: 1 }),
  // Likewise the quizzes: only those the reader may open.
  'GET /api/quizzes': () => json({ elements: [{ id: 'q1', name: 'Pánevní kosti' }], total: 1, page: 0 }),
  'GET /api/models/m2/usage': () => json({ type: 'x', title: 'x', status: 403, code: 'NOT_PERMITTED' }, 403),
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
});
afterEach(() => cleanup());

describe('model detail for a student', () => {
  it('shows the model without usage, state badge or actions, and never asks for the usage', async () => {
    render(remote(i18n, '/models/m2'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Pánev' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: i18n.t('models:detail.usage.title') })).toBeNull();
    expect(screen.queryByText(i18n.t('models:state.published'))).toBeNull();
    expect(screen.queryByRole('button', { name: i18n.t('models:detail.delete') })).toBeNull();
    expect(calls('GET', '/api/models/m2/usage')).toBe(0);
    // M3-3: the conversion warning is the teacher's, even when the API happens to carry it.
    expect(screen.queryByText(i18n.t('models:detail.conversionWarning'))).toBeNull();
    expect(screen.queryByText(i18n.t('models:detail.replacementFailed'))).toBeNull();
  });

  it('#1001: links the chapters with the model that the server lists for the student', async () => {
    render(remote(i18n, '/models/m2'));
    const link = await screen.findByRole('link', { name: 'Kyčel' });
    expect(link.getAttribute('href')).toBe('/chapters/c1');
    expect(screen.getByRole('heading', { name: i18n.t('models:detail.chapters') })).toBeTruthy();
    const listed = api.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/chapters'));
    expect(listed[0]).toContain('modelId=m2');
  });

  it('#1001: more chapters than are listed: a link to the list of chapters filtered by the model', async () => {
    const usual = api.getMockImplementation()!;
    onTestFinished(() => void api.mockImplementation(usual));
    api.mockImplementation(async (input, init) =>
      String(input).includes('/api/chapters')
        ? json({ elements: [{ id: 'c1', name: 'Kyčel' }], total: 23 })
        : usual(input, init),
    );
    render(remote(i18n, '/models/m2'));
    const all = await screen.findByRole('link', { name: i18n.t('models:detail.allChapters', { count: 23 }) });
    expect(all.getAttribute('href')).toBe('/chapters?model=m2');
  });

  it('#1020: links the quizzes with the model beside the chapters', async () => {
    render(remote(i18n, '/models/m2'));
    const link = await screen.findByRole('link', { name: 'Pánevní kosti' });
    expect(link.getAttribute('href')).toBe('/quizzes/q1');
    expect(screen.getByRole('heading', { name: i18n.t('models:detail.quizzes') })).toBeTruthy();
    const listed = api.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/quizzes'));
    expect(listed[0]).toContain('modelId=m2');
    expect(listed[0]).toContain('size=100');
  });

  it.each([
    ['none', () => json({ elements: [], total: 0, page: 0 })],
    ['a failed read', () => json({ type: 'x', title: 'x', status: 503, code: 'X' }, 503)],
  ])('#1020: %s: no part for the quizzes', async (_case, answer) => {
    const usual = api.getMockImplementation()!;
    onTestFinished(() => void api.mockImplementation(usual));
    api.mockImplementation(async (input, init) =>
      String(input).includes('/api/quizzes') ? answer() : usual(input, init),
    );
    const client = shellQueryClient();
    render(remote(i18n, '/models/m2', client));
    await screen.findByRole('link', { name: 'Kyčel' });
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole('heading', { name: i18n.t('models:detail.quizzes') })).toBeNull();
  });

  it('#1020: more quizzes than one read holds: says how many are shown', async () => {
    const usual = api.getMockImplementation()!;
    onTestFinished(() => void api.mockImplementation(usual));
    api.mockImplementation(async (input, init) =>
      String(input).includes('/api/quizzes')
        ? json({ elements: [{ id: 'q1', name: 'Pánevní kosti' }], total: 130, page: 0 })
        : usual(input, init),
    );
    render(remote(i18n, '/models/m2'));
    expect(await screen.findByText(i18n.t('models:detail.quizzesShown', { shown: 1, count: 130 }))).toBeTruthy();
  });

  it('#1058: a link to an area the model no longer has: the model opens and says so', async () => {
    const usual = api.getMockImplementation()!;
    onTestFinished(() => void api.mockImplementation(usual));
    api.mockImplementation(async (input, init) =>
      new URL(String(input), 'https://app').pathname === '/api/models/m2'
        ? json({
            id: 'm2',
            name: 'Pánev',
            state: 'published',
            processingState: 'ready',
            version: 1,
            model: { id: 'file' },
            otherTextures: [{ id: 't1', textureFileId: 'f1', csvContent: '#ff0000;Caput' }],
          })
        : usual(input, init),
    );
    render(remote(i18n, '/models/m2?area=Collum'));
    const gone = i18n.t('models:detail.areaGone', { area: 'Collum' });
    expect((await screen.findByText(gone, { exact: false })).textContent).toContain('Collum');
    cleanup();
    render(remote(i18n, '/models/m2?area=Caput'));
    await screen.findByRole('heading', { level: 1, name: 'Pánev' });
    expect(screen.queryByText(i18n.t('models:detail.areaGone', { area: 'Caput' }), { exact: false })).toBeNull();
  });

  it('#657: while the files are processed it only says so, nothing about publishing', async () => {
    render(remote(i18n, '/models/m6'));
    expect(await screen.findByText(i18n.t('models:detail.processingTextReader'))).toBeTruthy();
    expect(screen.queryByText(i18n.t('models:detail.processingText'))).toBeNull();
  });
});

describe('#638: a read in the background of an open model', () => {
  const readAgain = async (status: number) => {
    const client = shellQueryClient();
    render(remote(i18n, '/models/m2', client));
    await screen.findByRole('heading', { level: 1, name: 'Pánev' });
    const usual = api.getMockImplementation()!;
    onTestFinished(() => void api.mockImplementation(usual));
    api.mockImplementation(async (input, init) =>
      new URL(String(input), 'https://app').pathname === '/api/models/m2'
        ? json({ type: 'x', title: 'x', status, code: 'X' }, status)
        : usual(input, init),
    );
    await act(async () => {
      await client.refetchQueries();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  };

  // Unpublished or closed to this student meanwhile: nothing of it stays on screen.
  it.each([403, 404])('%s: the model is not shown any more', async (status) => {
    await readAgain(status);
    expect(screen.queryByRole('heading', { level: 1, name: 'Pánev' })).toBeNull();
  });

  it('503: the page stays', async () => {
    await readAgain(503);
    expect(screen.getByRole('heading', { level: 1, name: 'Pánev' })).toBeTruthy();
  });
});

describe('#638: a model once said to be gone stays gone until a read succeeds', () => {
  const usual = api.getMockImplementation()!;
  afterEach(() => void api.mockImplementation(usual));
  const open = async () => {
    const client = shellQueryClient();
    render(remote(i18n, '/models/m2', client));
    await screen.findByRole('heading', { level: 1, name: 'Pánev' });
    const read = () =>
      act(async () => {
        await client.refetchQueries();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    const answer = async (status: number) => {
      api.mockImplementation(async (input, init) =>
        status !== 200 && new URL(String(input), 'https://app').pathname === '/api/models/m2'
          ? json({ type: 'x', title: 'x', status, code: 'X' }, status)
          : usual(input, init),
      );
      await read();
    };
    return { answer, read };
  };

  it.each([403, 404])(
    '%s, then an outage: nothing of it comes back; a later successful read shows it',
    async (status) => {
      const { answer, read } = await open();
      await answer(status);
      expect(screen.queryByRole('heading', { level: 1, name: 'Pánev' })).toBeNull();
      await answer(503);
      await read();
      expect(screen.queryByRole('heading', { level: 1, name: 'Pánev' })).toBeNull();
      await answer(200);
      expect(screen.queryByRole('heading', { level: 1, name: 'Pánev' })).toBeTruthy();
    },
  );
});
