// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { configureAuth } from '@mish/auth';
import { remoteNames } from '@mish/mf-config';
import { App } from './App';
import { remoteForPath, remoteList } from './remotes';
import { fakeKeycloak } from './test/auth';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
  configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' }, fakeKeycloak(null).environment);
});

const render = (path: string) =>
  renderToString(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </I18nextProvider>,
  );

describe('shell', () => {
  it('mounts exactly the remotes of the release', () => {
    expect([...remoteList].sort()).toEqual([...remoteNames].sort());
  });

  it('maps a path to the remote mounted under it', () => {
    expect(remoteForPath('/models')).toBe('models');
    expect(remoteForPath('/models/abc')).toBe('models');
    expect(remoteForPath('/chapters/x')).toBe('chapters');
    expect(remoteForPath('/modelsx')).toBeUndefined();
    expect(remoteForPath('/')).toBeUndefined();
  });

  it('renders the home page in the template with texts from the catalog', () => {
    const html = render('/');
    expect(html).toContain(`<h1`);
    expect(html).toContain(i18n.t('home.title', { ns: 'shell' }));
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('href="/models"');
    expect(html).toContain('href="/chapters"');
    expect(html).toContain(i18n.t('skipLink', { ns: 'shell' }));
  });

  it('renders the account menu trigger without the menu code (loaded on first open)', () => {
    const html = render('/');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).not.toContain('role="menu"');
  });

  it('renders a 404 page for an unknown path', () => {
    expect(render('/nope')).toContain(i18n.t('notFound.title', { ns: 'shell' }));
  });
});
