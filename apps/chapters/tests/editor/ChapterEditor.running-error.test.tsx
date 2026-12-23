// @vitest-environment jsdom
import { Component, type ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

// #527: a retry would start the editor again from the stored content, so what a running editor throws goes on to
// the page's boundary (the local draft brings the text back there), even after a failed load.
// Stands in for anything in the running editor that throws.
vi.mock('../../src/editor/content/EditorToolbar', async () => {
  const { useState } = await import('react');
  return {
    EditorToolbar: function Broken() {
      const [broken, setBroken] = useState(false);
      if (broken) throw new TypeError('render bug');
      return <button onClick={() => setBroken(true)}>break</button>;
    },
  };
});
// The delete dialog's code never arrives: the first failed load of the page.
vi.mock('../../../../packages/ui/src/primitives/Dialog/Dialog', () => ({
  get Dialog(): never {
    throw Object.assign(new Error('Loading chunk 7 failed.'), { name: 'ChunkLoadError' });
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

async function openEditor() {
  render(<RemoteBoundary>{remote(i18n, '/chapters/c1/edit')}</RemoteBoundary>);
  await screen.findByDisplayValue(chapter.name);
  await waitFor(() => expect(document.querySelector('[data-editor-ready=true]')).not.toBeNull());
  return document.querySelector('[data-editor-ready]')!;
}

describe('an error of the running editor (#527)', () => {
  it('is not offered a retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
    const user = userEvent.setup();
    await openEditor();
    await user.click(screen.getByRole('button', { name: t('chapters:editor.actions.delete') }));
    await screen.findByText(t('common:lazyFailed.title'));
    await user.click(screen.getByRole('button', { name: t('common:lazyFailed.close') }));
    await user.click(screen.getByRole('button', { name: 'break' }));
    await screen.findByText('remote failed');
  });
});
