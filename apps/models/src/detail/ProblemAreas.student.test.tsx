// @vitest-environment jsdom
// AN-028: a student looking at a model never gets "Problémové oblasti" and the page never asks for them (hiding is not
// protection, the API answers 403 ROLE_REQUIRED anyway).
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';
import { fakeApi, json } from '../test/fakeApi';

vi.mock('@mish/3d-viewer', () => ({ ModelViewer: () => null, fromModelDetail: () => null }));

const { api, calls } = fakeApi({
  'GET /api/models/m1': () =>
    json({ id: 'm1', name: 'Lebka', state: 'published', processingState: 'ready', ownerId: 'alice-sub', version: 2 }),
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
});
afterEach(() => cleanup());

describe('model detail for a student', () => {
  it('has no problem areas and makes no analytics request', async () => {
    render(remote(i18n, '/models/m1'));
    await screen.findByRole('heading', { level: 1, name: 'Lebka' });
    expect(screen.queryByRole('heading', { name: i18n.t('analytics:areas.title') })).toBeNull();
    expect(calls('GET', '/api/analytics/models/m1/problem-areas')).toBe(0);
  });
});
