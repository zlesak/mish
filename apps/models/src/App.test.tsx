// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { RemoteRoute } from '@mish/mf-config/contract';
import { routes } from './routes';
import { fakeAuth } from './test/auth';
import { loadI18n, remote } from './test/render';

let i18n: I18n;
beforeAll(async () => {
  // Restoring: the session is not decided yet (no restore() call), as on the first render after a page load.
  fakeAuth(null);
  i18n = await loadI18n();
});

describe('models remote', () => {
  it('renders its page in the shell template under the base path, texts from the catalog', () => {
    const html = renderToString(remote(i18n, '/models'));
    // The shell's page template gives its h1 an id and tabIndex -1 (#443): matched with any attributes.
    expect(html).toMatch(new RegExp(`<h1[^>]*>${i18n.t('page.title', { ns: 'models' })}</h1>`));
    expect(html).toContain('data-base-path="/models"');
  });

  it('renders the shell 404 page for an unknown nested path under its base path', () => {
    expect(renderToString(remote(i18n, '/models/a/b/c'))).toMatch(/<h1[^>]*>not found<\/h1>/);
  });

  // M2 (W14): routes.ts is the remote's route list the e2e sweep visits; every listed route is a real page here,
  // with its role guard where it declares one. Lazy pages render their loading template (one h1) first.
  it.each(Object.entries(routes))('listed route %s renders a page, not the 404', (_key, route) => {
    const { path: template, example = '', role } = route as RemoteRoute;
    const path = template.replace(/:[^/]+/, example);
    const html = renderToString(remote(i18n, path ? `/models/${path}` : '/models'));
    expect(html).not.toMatch(/<h1[^>]*>not found<\/h1>/);
    expect(html).toMatch(/<h1[^>]*>[^<]+<\/h1>/);
    if (role) expect(html).toContain(`data-require-role="${role}"`);
  });
});
