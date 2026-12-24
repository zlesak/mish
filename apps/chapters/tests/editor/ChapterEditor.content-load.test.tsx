// @vitest-environment jsdom
import { Component, type ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

// #527: the editor whose own code does not arrive when the page opens is a message with a retry; the page stays.
const content = vi.hoisted(() => ({ offline: true }));
vi.mock('../../src/editor/content/TiptapEditor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/editor/content/TiptapEditor')>();
  return {
    get TiptapEditor() {
      if (content.offline) throw Object.assign(new Error('Loading chunk 9 failed.'), { name: 'ChunkLoadError' });
      return actual.TiptapEditor;
    },
  };
});

vi.mock('../../src/editor/StudentPreview', () => ({
  get StudentPreview(): never {
    throw Object.assign(new Error('Loading chunk 8 failed.'), { name: 'ChunkLoadError' });
  },
}));

/** Stands in for the shell's boundary around the remote. */
class RemoteBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <p>remote failed</p> : this.props.children;
  }
}

const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  description: null,
  version: 3,
  state: 'draft',
  ownerId: 'alice-sub',
  mainModelId: 'm1',
  modelIds: ['m1'],
  subchapterModels: [],
  content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

let i18n: I18n;
const t = (key: string) => i18n.t(key);

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'https://app');
    if (pathname === '/api/chapters/c1') return json(chapter);
    if (pathname === '/api/models/batch')
      return json([{ id: 'm1', name: 'Femur', state: 'published', model: { id: 'f' }, otherTextures: [] }]);
    if (pathname === '/api/quizzes') return json({ elements: [], total: 0, page: 0 });
    return json([]);
  });
});
afterEach(cleanup);

it('loads the editor again and keeps what was typed beside it (#527)', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  const user = userEvent.setup();
  render(<RemoteBoundary>{remote(i18n, '/chapters/c1/edit')}</RemoteBoundary>);
  await user.type(await screen.findByDisplayValue(chapter.name), ' II');
  const retry = await screen.findByRole('button', { name: t('common:lazyFailed.retry') });
  // NAV-012: the message names the part.
  const named = (key: string) => i18n.t('common:lazyFailed.partTitle', { part: t(key) });
  expect(screen.getByText(named('chapters:editor.content.title'))).toBeDefined();
  content.offline = false;
  await user.click(retry);
  await waitFor(() => expect(document.querySelector('[data-editor-ready=true]')).not.toBeNull());
  expect(screen.getByDisplayValue('Stehenní kost II')).toBeDefined();
  expect(screen.queryByText('remote failed')).toBeNull();
  await user.click(screen.getByRole('button', { name: t('chapters:editor.actions.preview') }));
  expect(await screen.findByText(named('chapters:editor.actions.preview'))).toBeDefined();
});
