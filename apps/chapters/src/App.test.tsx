// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { RemoteRoute } from '@mish/mf-config/contract';
import { routes } from './routes';
import { fakeAuth } from './test/auth';
import { loadI18n, remote } from './test/render';

// Server rendering while the session is still being restored: every page shows its template with one h1, never a blank or the 404.
let i18n: I18n;
beforeAll(async () => {
  fakeAuth(null);
  i18n = await loadI18n();
});

const render = (path: string) => renderToString(remote(i18n, path));
afterEach(() => cleanup());

describe('chapters remote', () => {
  it('renders its page in the shell template under the base path, texts from the catalog', () => {
    const html = render('/chapters');
    // The shell's page template gives its h1 an id and tabIndex -1 (#443): matched with any attributes.
    expect(html).toMatch(new RegExp(`<h1[^>]*>${i18n.t('page.title', { ns: 'chapters' })}</h1>`));
    expect(html).toContain('data-base-path="/chapters"');
  });

  it('renders the shell 404 page for an unknown nested path under its base path', () => {
    expect(render('/chapters/does-not-exist/more')).toMatch(/<h1[^>]*>not found<\/h1>/);
  });

  // M2 (W14): routes.ts is the remote's route list the e2e sweep visits; every listed route is a real page here,
  // with its role guard where it declares one.
  it.each(Object.entries(routes))('listed route %s renders a page, not the 404', (_key, route) => {
    const { path: template, example = '', role } = route as RemoteRoute;
    const path = template.replace(/:[^/]+/, example);
    const html = render(path ? `/chapters/${path}` : '/chapters');
    expect(html).not.toMatch(/<h1[^>]*>not found<\/h1>/);
    expect(html).toMatch(/<h1[^>]*>[^<]+<\/h1>/);
    if (role) expect(html).toContain(`data-require-role="${role}"`);
  });
});
