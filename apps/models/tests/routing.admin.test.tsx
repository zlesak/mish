// @vitest-environment jsdom
// An admin without the teacher role (D2) edits somebody else's model (model.edit-others); uploading stays a teacher's.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import { fakeApi, json } from './fakeApi';
import { loadI18n, remote } from './render';

const model = {
  id: 'm9',
  name: 'Koule',
  state: 'draft',
  processingState: 'ready',
  ownerId: 'alice-sub',
  version: 1,
  model: { id: 'f1', name: 'koule.obj', senseType: 'MODEL', relatedFiles: [] },
};
const { api, calls } = fakeApi({
  'GET /api/models/m9': () => json(model),
  'PUT /api/models/m9': () => json({ id: 'p', kind: 'model-processing', state: 'succeeded', created: 'x' }, 202),
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'Carol')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', api);
});
afterEach(() => cleanup());
const t = (key: string) => i18n.t(`models:${key}`);

describe('admin without the teacher role (D2)', () => {
  it('opens the edit page of an existing model past the guard of its own role and saves it', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/models/m9/edit'));
    const name = await screen.findByRole('textbox', { name: new RegExp(`^${t('form.name')}`) });
    // The guard of the role they have: its notice with a sign-in stands there after an expired session, as a teacher's.
    expect(document.querySelector('[data-require-role="admin"]')).not.toBeNull();
    await user.type(name, ' a míč');
    await user.click(screen.getByRole('button', { name: t('form.saveDraft') }));
    await waitFor(() => expect(calls('PUT', '/api/models/m9')).toBe(1));
  });

  it('still meets the teacher guard when uploading a new model', async () => {
    render(remote(i18n, '/models/new'));
    await screen.findByRole('heading', { level: 1, name: t('create.title') });
    expect(document.querySelector('[data-require-role="teacher"]')).not.toBeNull();
  });
});
