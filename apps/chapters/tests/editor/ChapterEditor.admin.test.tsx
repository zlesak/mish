// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';
import type { ContentEditorProps } from '../../src/editor/adapter';

// DEVCR-M2-10 MAJOR 1: an admin (carol, role `admin` only, D2) edits someone else's chapter (chapter.edit-others, D1),
// so the edit route lets an admin past the teacher guard; creating stays teacher-only (chapter.create: admin deny).
// The test's RequireRole stand-in wraps its page in `data-require-role`: the shell's real guard would show 403 there.
vi.mock('../../src/editor/content', () => ({
  ContentEditor: (props: ContentEditorProps) => <div role="textbox" aria-label={props.label} />,
}));

const chapter = {
  id: 'c1',
  name: 'Alicina kapitola',
  version: 2,
  state: 'draft',
  ownerId: 'alice-sub',
  mainModelId: 'femur',
  subchapterModels: [],
  content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
};
let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['admin'], 'carol')).restore();
  i18n = await loadI18n();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'https://app').pathname;
      const body =
        path === '/api/chapters/c1'
          ? chapter
          : path === '/api/chapters/c2'
            ? { ...chapter, id: 'c2', state: 'published' }
            : path === '/api/chapters/c2/public-sample'
              ? { sample: true, current: { chapterId: 'c2', name: chapter.name } }
              : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0));
});
afterEach(() => cleanup());

describe('the editor for an admin', () => {
  it("opens the edit route of someone else's chapter, past the teacher guard", async () => {
    render(remote(i18n, '/chapters/c1/edit'));
    expect(await screen.findByRole('textbox', { name: i18n.t('chapters:editor.content.label') })).toBeTruthy();
    expect(document.querySelector('[data-require-role="admin"]')).not.toBeNull();
    expect(screen.queryByText(i18n.t('chapters:editor.notOwner.title'))).toBeNull();
  });

  it('says on the sample chapter that a stored change is public at once (CH-078)', async () => {
    render(remote(i18n, '/chapters/c2/edit'));
    expect(await screen.findByText(i18n.t('chapters:publicSample.is.text'))).toBeTruthy();
  });

  it('meets the teacher guard on /chapters/new (creating is for teachers only)', async () => {
    render(remote(i18n, '/chapters/new'));
    await waitFor(() => expect(document.querySelector('[data-require-role="teacher"]')).not.toBeNull());
  });
});
