// @vitest-environment jsdom
// A student meets the shell's teacher guard on the edit page: sign-in or the 403 page (the shell's to show).
import { render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { fakeAuth, tokensFor } from './auth';
import { fakeApi } from './fakeApi';
import { loadI18n, remote } from './render';

// One persona per file: @mish/auth is configured once per module graph.
it('turns a student away from /models/:id/edit', async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
  const i18n = await loadI18n();
  vi.stubGlobal('fetch', fakeApi({}).api);
  render(remote(i18n, '/models/m9/edit'));
  await waitFor(() => expect(document.querySelector('[data-require-role="teacher"]')).not.toBeNull());
});
