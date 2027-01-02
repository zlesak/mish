// @vitest-environment jsdom
// #679: restoring a version without an answer: a restore that happened is taken as done, also on the next try, instead
// of "somebody else saved the chapter".
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { VersionRestore, type LostRestore } from '../../src/editor/VersionRestore';
import { loadI18n, testQueryClient } from '../render';
import { fakeAuth, tokensFor } from '../auth';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string) => json({ type: 'about:blank', title: code, status, code }, status);
const old = {
  version: 2,
  name: 'Stehenní kost (dřív)',
  savedAt: '2026-12-10T09:30:00Z',
  savedBy: { id: 'alice-sub', name: 'Alice Nováková' },
  content: { blocks: [{ id: 'old1', type: 'paragraph', data: { text: 'Starý úvod.' } }] },
};
const current = { id: 'c1', name: 'Stehenní kost', version: 3, state: 'draft', content: { blocks: [] } };

type Mode = 'ok' | 'refused' | 'outage' | 'offline' | 'lost' | 'unread' | 'blind';
let mode: Mode;
let stored: Record<string, unknown> & { version: number };
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (url.pathname === '/api/chapters/c1/versions/2') return json(old);
  if (mode === 'offline') throw new TypeError('Failed to fetch');
  if (method === 'GET')
    return ['unread', 'outage', 'blind'].includes(mode) ? problem(503, 'SERVICE_UNAVAILABLE') : json(stored);
  if (mode === 'refused') return problem(403, 'NOT_PERMITTED');
  if (mode === 'outage') return problem(503, 'SERVICE_UNAVAILABLE');
  if (url.searchParams.get('version') !== String(stored.version)) return problem(409, 'VERSION_CONFLICT');
  stored = { ...stored, name: old.name, content: old.content, version: stored.version + 1 };
  if (mode === 'lost' || mode === 'unread') throw new TypeError('Failed to fetch');
  return json(stored);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:editor.history.${key}`, options);
const restored = vi.fn();
const conflict = vi.fn();

function Harness() {
  const lostRef = useRef<LostRestore | undefined>(undefined);
  return (
    <VersionRestore
      chapterId="c1"
      versionNumber={2}
      currentVersion={3}
      state="draft"
      lostRef={lostRef}
      chapterName="Stehenní kost"
      dirty={false}
      subchapterModels={[]}
      mainAreas={[]}
      onRestored={restored}
      onConflict={conflict}
    />
  );
}

describe.each(['cs', 'en'])('#679: restoring a version, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });
  beforeEach(() => {
    mode = 'ok';
    stored = current;
    restored.mockClear();
    conflict.mockClear();
  });
  async function restore(next: () => void) {
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={testQueryClient()}>
          <MemoryRouter>
            <Harness />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    await user.click(await screen.findByRole('button', { name: t('restore', { version: 2 }) }));
    const confirm = await screen.findByRole<HTMLButtonElement>('button', { name: t('confirm') });
    // The version is read first: the confirmation names what the restore removes.
    await waitFor(() => expect(confirm.disabled).toBe(false));
    next();
    const press = () => user.click(screen.getByRole('button', { name: t('confirm') }));
    await press();
    return press;
  }
  /** The failure above the confirmation (which has a warning of its own). */
  const said = async (text: string) => expect(await screen.findByText(text)).toBeTruthy();

  it('a refusal stays a refusal', async () => {
    await restore(() => (mode = 'refused'));
    await said(t('failed', { reason: i18n.t('errors:NOT_PERMITTED') }));
  });
  it('an outage says that the result is not known', async () => {
    await restore(() => (mode = 'outage'));
    await said(t('unknown'));
    expect(restored).not.toHaveBeenCalled();
  });
  it('offline says that nothing was sent', async () => {
    await restore(() => {
      mode = 'offline';
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    });
    await said(t('offline'));
  });
  it('a lost answer of a restore that happened ends as restored', async () => {
    await restore(() => (mode = 'lost'));
    await waitFor(() => expect(restored).toHaveBeenCalledWith(expect.objectContaining({ version: 4 }), 2));
  });
  it('the next try after a lost answer finds its own restore', async () => {
    const press = await restore(() => (mode = 'unread'));
    await said(t('unknown'));
    mode = 'ok';
    await press();
    await waitFor(() => expect(restored).toHaveBeenCalledWith(expect.objectContaining({ version: 4 }), 2));
    expect(conflict).not.toHaveBeenCalled();
  });
  it('somebody else’s later change is still a conflict', async () => {
    const press = await restore(() => (mode = 'unread'));
    await said(t('unknown'));
    mode = 'ok';
    stored = { ...stored, name: 'Jinak', version: 5 };
    await press();
    await waitFor(() => expect(conflict).toHaveBeenCalled());
    expect(restored).not.toHaveBeenCalled();
  });
  it('a 409 after a lost try, when nothing can be read, is not said to be somebody else’s change', async () => {
    const press = await restore(() => (mode = 'unread'));
    await said(t('unknown'));
    mode = 'blind';
    await press();
    await said(t('unknown'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(conflict).not.toHaveBeenCalled();
    expect(restored).not.toHaveBeenCalled();
  });
  it('offline sends nothing', async () => {
    fetchSpy.mockClear();
    await restore(() => {
      mode = 'offline';
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    });
    await said(t('offline'));
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });
});
