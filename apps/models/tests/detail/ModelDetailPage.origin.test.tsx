// @vitest-environment jsdom
// MOD-052: the origin of the work on the model's detail; the source is a link only as a safe web address.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import { fakeApi, json } from '../fakeApi';

vi.mock('@mish/3d-viewer', () => ({ ModelViewer: () => null, fromModelDetail: () => null }));

const model = (id: string, source: string) => () =>
  json({
    id,
    name: 'Femur',
    state: 'published',
    processingState: 'ready',
    version: 1,
    creatorName: 'Alice Nová',
    ownerName: 'Alice Nová',
    origin: { author: 'Jan Novák', source, license: 'own-work' },
  });
const { api } = fakeApi({
  'GET /api/models/m1': model('m1', 'https://example.org/femur'),
  'GET /api/models/m2': model('m2', 'javascript:alert(1)'),
  'GET /api/chapters': () => json({ elements: [], total: 0 }),
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
});
afterEach(() => cleanup());

describe('the origin of the work on the model detail (MOD-052)', () => {
  it('says the author of the work, the source as a link and the licence, apart from whose the model is', async () => {
    render(remote(i18n, '/models/m1'));
    const link = await screen.findByRole('link', { name: 'https://example.org/femur' });
    expect(link.getAttribute('href')).toBe('https://example.org/femur');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByText(i18n.t('common:origin.authorOf', { name: 'Jan Novák' }))).toBeTruthy();
    const licence = i18n.t('common:origin.licenceOf', { name: i18n.t('common:origin.ownWork') });
    expect(screen.getByText(licence)).toBeTruthy();
    expect(screen.getByText(i18n.t('models:detail.owner', { name: 'Alice Nová' }))).toBeTruthy();
  });

  it('a source that is no safe web address is text only', async () => {
    render(remote(i18n, '/models/m2'));
    expect(await screen.findByText(/javascript:alert\(1\)/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /javascript/ })).toBeNull();
  });
});
