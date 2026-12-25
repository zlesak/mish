// @vitest-environment jsdom
// The parts of the model detail that load on their own: each one that does not is a message in its place.
import { render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import { fakeApi, json } from '../fakeApi';

vi.mock('@mish/ui/notification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/notification')>();
  const failed = Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' });
  return { ...actual, lazyRetry: () => actual.lazyRetry(() => Promise.reject(failed)) };
});

const model = { id: 'm1', name: 'Koule', state: 'draft', processingState: 'ready', ownerId: 'alice-sub', version: 3 };

it('keeps the page: the scene, the problem areas and the heatmap each say so', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  const { api } = fakeApi({
    'GET /api/models/m1': () => json({ ...model, model: { id: 'f1' } }),
    'GET /api/models/m1/usage': () => json({ chapters: [], quizzes: [], hiddenQuizzes: 0 }),
  });
  vi.stubGlobal('fetch', api);
  const i18n = await loadI18n();
  render(remote(i18n, '/models/m1'));
  await screen.findByRole('heading', { level: 1, name: 'Koule' });
  // #613: a model with a file has a place for its scene.
  expect(screen.getByRole('region', { name: i18n.t('models:detail.scene') })).toBeDefined();
  await waitFor(() =>
    expect(screen.queryAllByRole('button', { name: i18n.t('common:lazyFailed.retry') })).toHaveLength(3),
  );
  expect(screen.getByRole('button', { name: i18n.t('models:detail.publish') })).toBeDefined();
});
