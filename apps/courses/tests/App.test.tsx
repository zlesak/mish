// @vitest-environment jsdom
import { cleanup, render as mount, waitFor, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { RemoteRoute } from '@mish/mf-config/contract';
import { routes } from '../src/routes';
import { fakeAuth } from './auth';
import { loadI18n, remote } from './render';

// Rendering while the session is still being restored: every page shows its template with one h1, never a blank
// or the 404. As the chapters' App.test.tsx; the group pages moved here with #457.
let i18n: I18n;
// The page's one auth client (configured once).
let auth: ReturnType<typeof fakeAuth>;
beforeAll(async () => {
  auth = fakeAuth(null);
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

describe('courses remote', () => {
  it('renders the shell 404 page for an unknown nested path under its base path', async () => {
    expect(await render('/courses/does-not-exist/more')).toMatch(/<h1[^>]*>not found<\/h1>/);
  });

  // W14: routes.ts is the remote's route list the e2e sweep visits; every listed route is a real page here, behind its
  // role guard where it declares one and behind none where it declares none (#457: joining with a code is for every
  // signed-in role, R62, #234; the group pages for teachers, the admin let through by ManageGuard).
  it.each(Object.entries(routes))(
    'listed route %s renders a page, not the 404, with its role guard',
    async (_key, route) => {
      const { path: template, example = '', role } = route as RemoteRoute;
      const path = template.replace(/:[^/]+/, example);
      const html = await render(path ? `/courses/${path}` : '/courses');
      expect(html).not.toMatch(/<h1[^>]*>not found<\/h1>/);
      expect(html).toContain('data-base-path="/courses"');
      if (role) expect(html).toContain(`data-require-role="${role}"`);
      else expect(html).not.toContain('data-require-role');
    },
  );

  it('#457: the group pages are guarded for teachers, joining with a code is not', async () => {
    expect(await render('/courses/groups')).toContain('data-require-role="teacher"');
    expect(await render('/courses/groups/g1')).toContain('data-require-role="teacher"');
    expect(await render('/courses/join')).not.toContain('data-require-role');
  });
});

describe('courses remote (anonymous)', () => {
  beforeAll(async () => {
    await auth.restore();
  });

  // The notice says why the visitor of a link with a code is to sign in.
  it.each([
    ['/courses/join', 'list.joinByCode'],
    ['/courses', 'list.title'],
  ])('%s: the sign-in notice stands under the title of what was asked for', async (path, key) => {
    mount(remote(i18n, path));
    await screen.findByRole('button', { name: i18n.t('signIn.button', { ns: 'courses' }) });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(i18n.t(key, { ns: 'courses' }));
  });

  it('the sign-in button: a sign-in that does not start goes to /sign-in, which says so', async () => {
    window.history.pushState(null, '', '/courses');
    auth.port.signinUrl.mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mount(remote(i18n, '/courses'));
    await userEvent.click(await screen.findByRole('button', { name: i18n.t('signIn.button', { ns: 'courses' }) }));
    await vi.waitFor(() => expect(auth.navigate).toHaveBeenLastCalledWith('/sign-in?return=%2Fcourses'));
  });
});
