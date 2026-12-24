import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  followLink,
  listedRoutes,
  LOADING_SELECTOR,
  RENDERED_LOCATION_ATTRIBUTE,
  routeOfLink,
  routeTemplateOf,
} from './routes';

const origin = 'https://localhost:9543';

describe('routeOfLink', () => {
  it('keeps same-origin app pages as a path without query and hash', () => {
    expect(routeOfLink('/models', origin)).toBe('/models');
    expect(routeOfLink('https://localhost:9543/info#contact', origin)).toBe('/info');
    expect(routeOfLink('/chapters/sample?x=1', origin)).toBe('/chapters/sample');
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
      '#contact',
    ])
      expect(routeOfLink(href, origin), href).toBeNull();
  });
});

describe('listedRoutes and routeTemplateOf (M2: the sweep is driven by the apps’ route lists)', () => {
  const shell = { landing: '/', info: '/info', signIn: '/sign-in' };
  const remotes = {
    models: {
      basePath: '/models',
      routes: {
        list: { path: '' },
        create: { path: 'new', role: 'teacher' as const },
        detail: { path: ':modelId', example: 'sample' },
      },
    },
  };

  it('lists every shell path and every remote route under its base path, params by their example', () => {
    expect(listedRoutes(shell, remotes)).toEqual([
      { template: '/', path: '/' },
      { template: '/info', path: '/info' },
      { template: '/sign-in', path: '/sign-in' },
      { template: '/models', path: '/models' },
      { template: '/models/new', path: '/models/new', role: 'teacher' },
      { template: '/models/:modelId', path: '/models/sample' },
    ]);
  });

  it('refuses a parameter route without an example (the sweep could not visit it)', () => {
    expect(() => listedRoutes({}, { m: { basePath: '/m', routes: { d: { path: ':id' } } } })).toThrow(/example/);
  });

  it('matches a found path to its listed template, static segments before parameters', () => {
    const listed = listedRoutes(shell, remotes);
    expect(routeTemplateOf('/models/new', listed)).toBe('/models/new');
    expect(routeTemplateOf('/models/jiny-model', listed)).toBe('/models/:modelId');
    expect(routeTemplateOf('/info', listed)).toBe('/info');
    expect(routeTemplateOf('/profile', listed)).toBeUndefined();
    expect(routeTemplateOf('/models/a/b', listed)).toBeUndefined();
  });
});

// M2-7: a listing links many pages of one template (every model's detail and edit page); the sweep visits one page
// per template, so the queue stays under MAX_ROUTES however much content the stack holds.
describe('following links', () => {
  const listed = listedRoutes(
    { landing: '/', info: '/info' },
    {
      models: {
        basePath: '/models',
        routes: { list: { path: '' }, create: { path: 'new' }, detail: { path: ':modelId', example: 'sample' } },
      },
    },
  );

  it('visits a linked page of a template nothing queued yet, skips further pages of a queued template', () => {
    expect(followLink('/models/abc', ['/', '/info'], listed)).toBe('visit');
    expect(followLink('/models/def', ['/', '/models/sample'], listed)).toBe('skip');
    expect(followLink('/models/sample', ['/models/sample'], listed)).toBe('skip');
    // A static segment is its own template, not a page of /models/:modelId.
    expect(followLink('/models/new', ['/models/sample'], listed)).toBe('visit');
  });

  it('a link no list declares is still reported, whatever is queued', () => {
    expect(followLink('/profile', ['/models/sample'], listed)).toBe('unlisted');
    expect(followLink('/models/a/b', ['/models/sample'], listed)).toBe('unlisted');
  });

  it('many links of one template add one page at most (mutant guard for the MAX_ROUTES overflow)', () => {
    const queue = ['/'];
    for (let i = 0; i < 60; i++)
      if (followLink(`/models/m${i}`, queue, listed) === 'visit') queue.push(`/models/m${i}`);
    expect(queue).toEqual(['/', '/models/m0']);
  });
});

// W13: a shell page behind sign-in is swept only by a signed-in persona, like a remote route with a role.
describe('route list of the release', () => {
  it('/profile is listed with the role student', async () => {
    const { routeList } = await import('./route-list');
    expect(routeList.find((route) => route.template === '/profile')).toEqual({
      template: '/profile',
      path: '/profile',
      role: 'student',
    });
  });
});

// #483: settle() waits until the shell has committed the URL and no element matches LOADING_SELECTOR; the shell and the
// placeholders must render what it looks for (their own unit tests check the rendered DOM: renderedLocation.test.tsx,
// PageLoading.test.tsx, feedback.test.tsx), or settle() stops waiting.
describe('settle() and what the apps render for it (#483)', () => {
  const source = (file: string) => readFileSync(path.resolve(import.meta.dirname, '../..', file), 'utf8');

  it('waits for the location the shell commits: the same attribute, written by App', () => {
    expect(source('apps/shell/src/layout/renderedLocation.ts')).toContain(
      `export const RENDERED_LOCATION_ATTRIBUTE = '${RENDERED_LOCATION_ATTRIBUTE}';`,
    );
    expect(source('apps/shell/src/App.tsx')).toMatch(/^ {2}useRenderedLocation\(\);$/m);
  });

  it('looks for data-loading, which the shell’s placeholder pages and the Skeleton of @mish/ui render', () => {
    expect(LOADING_SELECTOR).toBe('[data-loading]');
    // #667, #756: the shell's loading page shows @mish/ui's Skeleton, which carries the mark, through SlowSkeleton.
    expect(source('apps/shell/src/layout/PageLoading.tsx')).toMatch(/<SlowSkeleton /);
    expect(source('packages/ui/src/primitives/Skeleton/SlowSkeleton.tsx')).toMatch(/<Skeleton \{\.\.\.shapes\} \/>/);
    for (const file of ['apps/shell/src/auth/AuthPending.tsx', 'packages/ui/src/primitives/Skeleton/Skeleton.tsx'])
      expect(source(file), file).toMatch(/\sdata-loading=""/);
  });

  it('every Suspense fallback of the shell’s routes is PageLoading, not a placeholder of its own', () => {
    for (const file of ['apps/shell/src/App.tsx', 'apps/shell/src/RemoteRoute.tsx']) {
      const text = source(file);
      const fallbacks = text.match(/<Suspense\s+fallback=\{[\s\S]*?\}>/g) ?? [];
      expect(fallbacks.length, file).toBeGreaterThan(0);
      for (const fallback of fallbacks)
        // PageLoading with whatever it is given, and nothing around or instead of it.
        expect(fallback.replace(/\s+/g, ' '), file).toMatch(/^<Suspense fallback=\{<PageLoading( [^<>{}]*)?\/>\}>$/);
      expect(text.match(/<Suspense\b/g)?.length, `${file}: every Suspense has its fallback`).toBe(fallbacks.length);
    }
  });
});
