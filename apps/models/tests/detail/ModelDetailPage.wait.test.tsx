// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { fakeApi, json } from '../fakeApi';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, shellQueryClient } from '../render';

// #825: the viewer's code that never arrives.
vi.mock('../../src/detail/Scene', () => ({
  default: () => {
    // How a component waits.
    throw new Promise(() => {});
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the wait for the scene of a model', () => {
  it('is the shell’s, which offers a reload once it takes long', async () => {
    await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
    const { api } = fakeApi({
      'GET /api/models/m1': () =>
        json({
          id: 'm1',
          name: 'Koule',
          version: 1,
          state: 'published',
          processingState: 'ready',
          model: { id: 'f1' },
        }),
    });
    vi.stubGlobal('fetch', api);
    const i18n = await loadI18n();
    render(
      remote(i18n, '/models/m1', shellQueryClient(), MemoryRouter, {
        Waiting: ({ label }) => <button>wait: {label}</button>,
      }),
    );
    expect(await screen.findByRole('button', { name: `wait: ${i18n.t('models:detail.sceneLoading')}` })).toBeDefined();
  });
});
