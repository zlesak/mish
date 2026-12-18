// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import { cleanup, render as mount, screen } from '@testing-library/react';
import { getAuthClient } from '@mish/auth';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { RemoteRoute } from '@mish/mf-config/contract';
import { routes } from './routes';
import { fakeAuth } from './test/auth';
import { loadI18n, remote, stubEmptyApi, warmUp } from './test/render';

// Server rendering while the session is still being restored: every page shows its template with one h1, never a blank or the 404.
let i18n: I18n;
beforeAll(async () => {
  fakeAuth(null);
  stubEmptyApi();
  i18n = await loadI18n();
});

const render = (path: string) => renderToString(remote(i18n, path));
afterEach(() => cleanup());

describe('quizzes remote', () => {
  it('renders its page in the shell template under the base path, texts from the catalog', () => {
    const html = render('/quizzes');
    // The shell's page template gives its h1 an id and tabIndex -1 (#443): matched with any attributes.
    expect(html).toMatch(new RegExp(`<h1[^>]*>${i18n.t('page.title', { ns: 'quizzes' })}</h1>`));
    expect(html).toContain('data-base-path="/quizzes"');
  });

  it('renders the shell 404 page for an unknown nested path under its base path', () => {
    expect(render('/quizzes/does-not-exist/more')).toMatch(/<h1[^>]*>not found<\/h1>/);
  });

  // M2 (W14): routes.ts is the remote's route list the e2e sweep visits; every listed route is a real page here,
  // with its role guard where it declares one.
  it.each(Object.entries(routes))('listed route %s renders a page, not the 404', (_key, route) => {
    const { path: template, example = '', role } = route as RemoteRoute;
    const path = template.replace(/:[^/]+/, example);
    const html = render(path ? `/quizzes/${path}` : '/quizzes');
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
