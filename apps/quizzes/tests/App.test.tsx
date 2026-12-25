// @vitest-environment jsdom
import { cleanup, render as mount, waitFor, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getAuthClient } from '@mish/auth';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { RemoteRoute } from '@mish/mf-config/contract';
import { routes } from '../src/routes';
import { fakeAuth } from './auth';
import { loadI18n, remote, stubEmptyApi, warmUp } from './render';

// Rendering while the session is still being restored: every page shows its template with one h1, never a blank or the 404.
let i18n: I18n;
let auth: ReturnType<typeof fakeAuth>;
beforeAll(async () => {
  auth = fakeAuth(null);
  stubEmptyApi();
  i18n = await loadI18n();
});

/** The page as first shown: lazy pages come with their code (the shell's boundary, not the remote, waits for it). */
async function render(path: string): Promise<string> {
  const view = mount(remote(i18n, path));
  await waitFor(() => expect(view.container.querySelector('h1')).not.toBeNull());
  const html = view.container.innerHTML;
  view.unmount();
  return html;
}
afterEach(() => cleanup());

describe('quizzes remote', () => {
  it('renders its page in the shell template under the base path, texts from the catalog', async () => {
    const html = await render('/quizzes');
    // The shell's page template gives its h1 an id and tabIndex -1 (#443): matched with any attributes.
    expect(html).toMatch(new RegExp(`<h1[^>]*>${i18n.t('page.title', { ns: 'quizzes' })}</h1>`));
    expect(html).toContain('data-base-path="/quizzes"');
  });

  it('renders the shell 404 page for an unknown nested path under its base path', async () => {
    expect(await render('/quizzes/does-not-exist/more')).toMatch(/<h1[^>]*>not found<\/h1>/);
  });

  // M2 (W14): routes.ts is the remote's route list the e2e sweep visits; every listed route is a real page here,
  // with its role guard where it declares one.
  it.each(Object.entries(routes))('listed route %s renders a page, not the 404', async (_key, route) => {
    const { path: template, example = '', role } = route as RemoteRoute;
    const path = template.replace(/:[^/]+/, example);
    const html = await render(path ? `/quizzes/${path}` : '/quizzes');
    expect(html).not.toMatch(/<h1[^>]*>not found<\/h1>/);
    expect(html).toMatch(/<h1[^>]*>[^<]+<\/h1>/);
    if (role) expect(html).toContain(`data-require-role="${role}"`);
  });
});

describe('quizzes remote (anonymous)', () => {
  beforeAll(async () => {
    await getAuthClient().restore();
    await warmUp(i18n, '/quizzes');
  });

  it('the sign-in button: a sign-in that does not start goes to /sign-in, which says so', async () => {
    window.history.pushState(null, '', '/quizzes');
    auth.port.signinUrl.mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mount(remote(i18n, '/quizzes'));
    await userEvent.click(await screen.findByRole('button', { name: i18n.t('signIn.button', { ns: 'quizzes' }) }));
    await vi.waitFor(() => expect(auth.navigate).toHaveBeenLastCalledWith('/sign-in?return=%2Fquizzes'));
  });

  it('asks an anonymous visitor to sign in on the attempt route', async () => {
    mount(remote(i18n, '/quizzes/abc/attempt'));
    expect(await screen.findByRole('button', { name: i18n.t('signIn.button', { ns: 'quizzes' }) })).toBeTruthy();
  });

  it('gives each student route its own title for the anonymous notice (unique titles, sweep)', async () => {
    const titles = new Set<string>();
    for (const path of ['/quizzes', '/quizzes/a', '/quizzes/a/attempt', '/quizzes/results', '/quizzes/results/r']) {
      const { unmount } = mount(remote(i18n, path));
      titles.add((await screen.findByRole('heading', { level: 1 })).textContent ?? '');
      unmount();
    }
    expect(titles.size).toBe(5);
  });
});
