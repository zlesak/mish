// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { RemoteRoute } from '@mish/mf-config/contract';
import { routes } from './routes';
import { fakeAuth } from './test/auth';
import { loadI18n, remote } from './test/render';

// Server rendering while the session is still being restored: every page shows its template with one h1, never a blank
// or the 404. As the chapters' App.test.tsx; the group pages moved here with #457.
let i18n: I18n;
beforeAll(async () => {
  fakeAuth(null);
  i18n = await loadI18n();
});

const render = (path: string) => renderToString(remote(i18n, path));
afterEach(() => cleanup());

describe('courses remote', () => {
  it('renders the shell 404 page for an unknown nested path under its base path', () => {
    expect(render('/courses/does-not-exist/more')).toMatch(/<h1[^>]*>not found<\/h1>/);
  });

  // W14: routes.ts is the remote's route list the e2e sweep visits; every listed route is a real page here, behind its
  // role guard where it declares one and behind none where it declares none (#457: joining with a code is for every
  // signed-in role, R62, #234; the group pages for teachers, the admin let through by ManageGuard).
  it.each(Object.entries(routes))('listed route %s renders a page, not the 404, with its role guard', (_key, route) => {
    const { path: template, example = '', role } = route as RemoteRoute;
    const path = template.replace(/:[^/]+/, example);
    const html = render(path ? `/courses/${path}` : '/courses');
    expect(html).not.toMatch(/<h1[^>]*>not found<\/h1>/);
    expect(html).toContain('data-base-path="/courses"');
    if (role) expect(html).toContain(`data-require-role="${role}"`);
    else expect(html).not.toContain('data-require-role');
  });

  it('#457: the group pages are guarded for teachers, joining with a code is not', () => {
    expect(render('/courses/groups')).toContain('data-require-role="teacher"');
    expect(render('/courses/groups/g1')).toContain('data-require-role="teacher"');
    expect(render('/courses/join')).not.toContain('data-require-role');
  });
});
