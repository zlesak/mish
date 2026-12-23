// @vitest-environment jsdom
import { Component, type ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

// #527: the same after another load has failed, when every error of a lazy part is kept by its section.
const menu = vi.hoisted(() => ({ offline: false }));
vi.mock('@mish/ui/menu', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/menu')>();
  return {
    ...actual,
    get MenuButton() {
      if (menu.offline) throw Object.assign(new Error('Loading chunk 5 failed.'), { name: 'ChunkLoadError' });
      return actual.MenuButton;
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

describe('a menu of the editor after an earlier failed load (#527)', () => {
  it('leaves the editor untouched through the retry', async () => {
    const user = userEvent.setup();
    const editor = await openEditor();
    await user.click(screen.getByRole('button', { name: t('chapters:editor.actions.delete') }));
    await screen.findByText(t('common:lazyFailed.title'));
    await user.click(screen.getByRole('button', { name: t('common:lazyFailed.close') }));
    const insert = () => screen.getByRole('button', { name: t('chapters:editor.toolbar.insert') });
    const retry = () => screen.getByRole('button', { name: t('common:lazyFailed.retry') });

    menu.offline = true;
    await user.click(insert());
    await screen.findByText(t('common:lazyFailed.title'));
    expect(screen.queryByText('remote failed')).toBeNull();
    expect(document.querySelector('[data-editor-ready]')).toBe(editor);
    expect(document.activeElement).toBe(retry());
    // The message is no part of the toolbar's arrow keys: its buttons stay reachable with Tab after it renders again.
    await user.type(screen.getByDisplayValue(chapter.name), 'x');
    await user.clear(screen.getByLabelText(new RegExp(`^${t('chapters:editor.basics.name')}`)));
    await user.type(screen.getByLabelText(new RegExp(`^${t('chapters:editor.basics.name')}`)), chapter.name);
    expect(retry().tabIndex).toBe(0);
    retry().focus();

    await user.click(screen.getByRole('button', { name: t('common:lazyFailed.close') }));
    expect(screen.queryByText(t('common:lazyFailed.title'))).toBeNull();
    expect(document.activeElement).toBe(insert());
    await user.click(insert());
    await screen.findByText(t('common:lazyFailed.title'));
    await user.click(retry());
    await screen.findByText(t('common:lazyFailed.text'));
    expect(document.querySelector('[data-editor-ready]')).toBe(editor);

    menu.offline = false;
    await user.click(retry());
    await screen.findByRole('menu');
    expect(screen.queryByText(t('common:lazyFailed.title'))).toBeNull();
    expect(document.querySelector('[data-editor-ready]')).toBe(editor);
    expect(screen.getAllByRole('button', { name: t('chapters:editor.toolbar.insert'), hidden: true })).toHaveLength(1);
  });
});
