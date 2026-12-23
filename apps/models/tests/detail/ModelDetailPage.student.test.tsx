// @vitest-environment jsdom
// The detail as a student sees it: no actions and no "Kde se model používá" (model.read-usage is teachers' and admins'
// only; the request would be a 403 and the section would show who uses the model).
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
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
});
