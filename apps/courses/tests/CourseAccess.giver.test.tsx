// @vitest-environment jsdom
// CRS-044: equal accesses of a course given by different people are told apart, on the row and by the name of its
// remove button; one's own row says nothing more.
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { CourseAccess } from '../src/CourseAccess';
import { loadI18n, testQueryClient } from './render';
import { fakeAuth, tokensFor } from './auth';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const grant = (id: string, creatorId: string, creatorName: string | null, createdByAdmin = false) => ({
  id,
  courseId: 'K',
  target: { type: 'all-authenticated' },
  unreachedChapterIds: [],
  creatorId,
  creatorName,
  createdByAdmin,
});
const grants = [
  grant('g1', 'alice-sub', 'Alice Nováková'),
  grant('g2', 'dana-sub', 'Dana Učitelka'),
  grant('g3', 'gone-0a1b2c', null),
  grant('g4', 'carol-sub', null, true),
];

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await import('@mish/ui/dialog');
  vi.stubGlobal('fetch', () => Promise.resolve(json(grants)));
}, 60_000);
afterEach(cleanup);

describe.each([
  {
    language: 'cs',
    own: 'Odebrat zpřístupnění: Všichni přihlášení',
    dana: 'Zpřístupňuje Dana Učitelka',
    gone: 'Zpřístupňuje učitel …0a1b2c',
    inLabel: ['zpřístupňuje Dana Učitelka', 'zpřístupňuje učitel …0a1b2c', 'od správce'],
  },
  {
    language: 'en',
    own: 'Remove grant: All signed-in users',
    dana: 'Given by Dana Učitelka',
    gone: 'Given by teacher …0a1b2c',
    inLabel: ['given by Dana Učitelka', 'given by teacher …0a1b2c', 'from an administrator'],
  },
])('CRS-044: who gave a course’s access, $language', ({ language, own, dana, gone, inLabel }) => {
  it('names the giver of another’s row and button, and nothing on one’s own', async () => {
    await i18n.changeLanguage(language);
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={testQueryClient()}>
          <MemoryRouter>
            <CourseAccess courseId="K" groupsHref="/courses/groups" onChanged={() => undefined} />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const list = await screen.findByRole('list', { name: i18n.t('courses:access.list') });
    const rows = within(list).getAllByRole('listitem');
    const buttons = [own, ...inLabel.map((giver) => `${own}, ${giver}`)];
    rows.forEach((row, at) => expect(within(row).getByRole('button', { name: buttons[at] })).toBeTruthy());
    expect(rows[0]!.textContent).not.toContain('Alice');
    expect(rows[0]!.textContent).not.toContain(i18n.t('courses:access.giver.named', { name: '' }).trim());
    expect(within(rows[1]!).getByText(dana)).toBeTruthy();
    expect(within(rows[2]!).getByText(gone)).toBeTruthy();
    expect(within(rows[3]!).getByText(i18n.t('courses:access.byAdmin'))).toBeTruthy();

    await user.click(within(rows[1]!).getByRole('button', { name: buttons[1] }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(`, ${inLabel[0]}`);
  });
});
