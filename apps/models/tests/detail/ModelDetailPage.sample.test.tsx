// @vitest-environment jsdom
// CH-078: a teacher reads on the model's page that the public sample shows it.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import { fakeApi, json } from '../fakeApi';

vi.mock('@mish/3d-viewer', () => ({ ModelViewer: () => null, fromModelDetail: () => null }));

const model = (id: string) => () =>
  json({ id, name: 'Femur', state: 'published', processingState: 'ready', version: 1, ownerId: 'alice-sub' });
const usage = (chapterId: string) => () =>
  json({ chapters: [{ id: chapterId, name: 'Kapitola' }], quizzes: [], hiddenQuizzes: 0 });
const mark = () => json({ sample: false, current: { chapterId: 'c1', name: 'Stehenní kost' } });
const { api } = fakeApi({
  'GET /api/models/m1': model('m1'),
  'GET /api/models/m2': model('m2'),
  'GET /api/models/m1/usage': usage('c1'),
  'GET /api/models/m2/usage': usage('c2'),
  'GET /api/chapters/c1/public-sample': mark,
  'GET /api/chapters/c2/public-sample': mark,
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
});
afterEach(() => cleanup());

describe('the public sample on the model detail', () => {
  it('says so when the sample chapter uses the model', async () => {
    render(remote(i18n, '/models/m1'));
    expect(await screen.findByText(i18n.t('models:detail.publicSample.text', { name: 'Stehenní kost' }))).toBeTruthy();
  });

  it('says nothing for a model the sample does not use', async () => {
    render(remote(i18n, '/models/m2'));
    await screen.findByRole('link', { name: 'Kapitola' });
    await vi.waitFor(() =>
      expect(api.mock.calls.some((c) => String(c[0]).includes('/api/chapters/c2/public-sample'))).toBe(true),
    );
    expect(screen.queryByText(i18n.t('models:detail.publicSample.title'))).toBeNull();
  });
});
