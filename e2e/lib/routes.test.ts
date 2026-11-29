import { describe, expect, it } from 'vitest';
import { listedRoutes, routeOfLink, routeTemplateOf } from './routes';

const origin = 'https://localhost:9543';

describe('routeOfLink', () => {
  it('keeps same-origin app pages as a path without query and hash', () => {
    expect(routeOfLink('/models', origin)).toBe('/models');
    expect(routeOfLink('https://localhost:9543/informace#kontakt', origin)).toBe('/informace');
    expect(routeOfLink('/chapters/ukazka?x=1', origin)).toBe('/chapters/ukazka');
    expect(routeOfLink('/models/', origin)).toBe('/models');
    expect(routeOfLink('/', origin)).toBe('/');
  });

  it('drops other origins, Keycloak, the API, release files and non-http links', () => {
    for (const href of [
      'https://example.org/',
      'http://localhost:9543/',
      '/auth/realms/mish/account',
      '/api/health',
      '/remotes/models/remoteEntry.js',
      '/static/js/index.js',
      '/auth-callback.html',
      '/robots.txt',
      'mailto:podpora@example.org',
      'tel:123',
      '#kontakt',
    ])
      expect(routeOfLink(href, origin), href).toBeNull();
  });
});

describe('listedRoutes and routeTemplateOf (M2: the sweep is driven by the apps’ route lists)', () => {
  const shell = { landing: '/', info: '/informace', signIn: '/prihlaseni' };
  const remotes = {
    models: {
      basePath: '/models',
      routes: {
        list: { path: '' },
        create: { path: 'novy', role: 'teacher' as const },
        detail: { path: ':modelId', example: 'ukazka' },
      },
    },
  };

  it('lists every shell path and every remote route under its base path, params by their example', () => {
    expect(listedRoutes(shell, remotes)).toEqual([
      { template: '/', path: '/' },
      { template: '/informace', path: '/informace' },
      { template: '/prihlaseni', path: '/prihlaseni' },
      { template: '/models', path: '/models' },
      { template: '/models/novy', path: '/models/novy', role: 'teacher' },
      { template: '/models/:modelId', path: '/models/ukazka' },
    ]);
  });

  it('refuses a parameter route without an example (the sweep could not visit it)', () => {
    expect(() => listedRoutes({}, { m: { basePath: '/m', routes: { d: { path: ':id' } } } })).toThrow(/example/);
  });

  it('matches a found path to its listed template, static segments before parameters', () => {
    const listed = listedRoutes(shell, remotes);
    expect(routeTemplateOf('/models/novy', listed)).toBe('/models/novy');
    expect(routeTemplateOf('/models/jiny-model', listed)).toBe('/models/:modelId');
    expect(routeTemplateOf('/informace', listed)).toBe('/informace');
    expect(routeTemplateOf('/profil', listed)).toBeUndefined();
    expect(routeTemplateOf('/models/a/b', listed)).toBeUndefined();
  });
});

// W13: a shell page behind sign-in is swept only by a signed-in persona, like a remote route with a role.
describe('route list of the release', () => {
  it('/profil is listed with the role student', async () => {
    const { routeList } = await import('./route-list');
    expect(routeList.find((route) => route.template === '/profil')).toEqual({
      template: '/profil',
      path: '/profil',
      role: 'student',
    });
  });
});
