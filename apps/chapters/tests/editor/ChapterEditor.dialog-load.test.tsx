// @vitest-environment jsdom
import { Component, type ReactNode } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

// The editor with a dialog whose code does not arrive: the import is rejected while `offline` is set.
const network = vi.hoisted(() => ({ offline: false }));
vi.mock('../../../../packages/ui/src/primitives/Dialog/Dialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/dialog')>();
  return {
    ...actual,
    get Dialog() {
      if (network.offline) throw Object.assign(new Error('Loading chunk 7 failed.'), { name: 'ChunkLoadError' });
      return actual.Dialog;
    },
  };
});
// The form of who reads the chapter never arrives in this file.
vi.mock('../../src/access/PublishAccess', async () => {
  const { lazy } = await import('react');
  return { default: lazy(() => new Promise<never>(() => undefined)) };
});
vi.mock('../../src/editor/content', () => ({ ContentEditor: () => <div role="textbox" /> }));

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
afterEach(() => {
  network.offline = false;
  cleanup();
});

// One test: the dialog's lazy component is shared by the whole file, and once loaded it stays loaded.
describe('a dialog of the editor that does not load (#527)', () => {
  it('leaves the editor and its input, can be closed, retried and then opens', async () => {
    const user = userEvent.setup();
    render(<RemoteBoundary>{remote(i18n, '/chapters/c1/edit')}</RemoteBoundary>);
    const name = await screen.findByDisplayValue(chapter.name);
    await user.type(name, ' dlouhá');
    const opener = screen.getByRole('button', { name: t('chapters:editor.actions.delete') });
    const retry = () => screen.getByRole('button', { name: t('common:lazyFailed.retry') });

    network.offline = true;
    await user.click(opener);
    await screen.findByText(t('common:lazyFailed.title'));
    expect(screen.queryByText('remote failed')).toBeNull();
    expect(screen.getByDisplayValue('Stehenní kost dlouhá')).toBeDefined();
    expect(document.activeElement).toBe(retry());

    // Closing: the dialog is closed and the keyboard is back on what opened it; the next press asks again.
    await user.click(screen.getByRole('button', { name: t('common:lazyFailed.close') }));
    expect(screen.queryByText(t('common:lazyFailed.title'))).toBeNull();
    expect(document.activeElement).toBe(opener);
    await user.click(opener);
    await screen.findByText(t('common:lazyFailed.title'));

    // Still offline: the message stays and so does the keyboard.
    await user.click(retry());
    const before = await screen.findByText(t('common:lazyFailed.text'));
    await user.click(retry());
    await waitFor(() => expect(screen.getByText(t('common:lazyFailed.text'))).not.toBe(before));
    expect(document.activeElement).toBe(retry());

    network.offline = false;
    await user.click(retry());
    const dialog = await screen.findByRole('alertdialog');
    expect(screen.queryByText(t('common:lazyFailed.title'))).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: t('chapters:editor.deleteDialog.cancel') }));
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(screen.getByDisplayValue('Stehenní kost dlouhá')).toBeDefined();
  });

  it('does not publish a draft whose choice of readers has not loaded', async () => {
    const user = userEvent.setup();
    render(<RemoteBoundary>{remote(i18n, '/chapters/c1/edit')}</RemoteBoundary>);
    await screen.findByDisplayValue(chapter.name);
    await user.click(screen.getByRole('button', { name: t('chapters:editor.actions.publish') }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: /^Publikovat/ });
    expect(confirm.hasAttribute('disabled')).toBe(true);
  });
});
