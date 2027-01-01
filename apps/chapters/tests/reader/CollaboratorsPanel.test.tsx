// @vitest-environment jsdom
// "Spolupracovníci" in the chapter detail (ADR 0010 R99, R103, #393; CRS-034): the list the server sends, adding a
// teacher found by name (`searchTeachers`) with the right "Smí použít v kurzech", the refusals as a focused notice that
// is not a live region, removing with a confirmation and the keyboard kept in the panel.
import { cleanup, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getListChapterAccessGrantsQueryKey } from '@mish/api-client/chapters';
import { I18nextProvider, type I18n } from '@mish/i18n';
import CollaboratorsPanel from '../../src/reader/CollaboratorsPanel';
import { loadI18n, testQueryClient } from '../render';
import { fakeAuth, tokensFor } from '../auth';
import { heldWrites } from '../heldWrites';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json({ type: 'about:blank', title: code, status, code, ...extra }, status);

interface Collaborator {
  userId: string;
  name: string | null;
  login: string | null;
  right: 'share' | 'edit';
}
const dana: Collaborator = { userId: 'dana-sub', name: 'Dana Učitelová', login: 'dana', right: 'share' };
const eva: Collaborator = { userId: 'eva-sub', name: 'Eva Třetí', login: 'eva', right: 'share' };

let collaborators: Collaborator[];
/** What getChapterCollaboratorImpact answers; 'fail' = it cannot be read. */
let impact: Record<string, unknown> | 'fail' | 'never';
let putAnswer: (userId: string, body: Record<string, unknown>) => Response;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  const key = `${method} ${url.pathname}`;
  if (key === 'GET /api/chapters/c1/collaborators') return json({ elements: collaborators });
  if (key === 'GET /api/chapters/c1/collaborators/dana-sub/impact')
    return impact === 'never'
      ? new Promise<Response>(() => undefined)
      : impact === 'fail'
        ? problem(503, 'SERVICE_UNAVAILABLE')
        : json(impact);
  const put = /^PUT \/api\/chapters\/c1\/collaborators\/(.+)$/.exec(key);
  if (put) return putAnswer(put[1]!, JSON.parse(String(init?.body)) as Record<string, unknown>);
  const del = /^DELETE \/api\/chapters\/c1\/collaborators\/(.+)$/.exec(key);
  if (del) {
    collaborators = collaborators.filter((c) => c.userId !== del[1]);
    return new Response(null, { status: 204 });
  }
  if (key === 'GET /api/users/teachers' && url.searchParams.get('q') === 'mnoho')
    return json(Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: `Mnoho ${i}`, login: `m${i}` })));
  if (key === 'GET /api/users/teachers')
    return json([
      { id: 'alice-sub', name: 'Alice Učitelová', login: 'alice' },
      { id: 'dana-sub', name: 'Dana Učitelová', login: 'dana' },
      { id: 'eva-sub', name: 'Eva Třetí', login: 'eva' },
    ]);
  return problem(404, 'NOT_FOUND');
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/select-dialog')]);
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  collaborators = [dana];
  impact = { students: 0, everyone: false, from: null, courses: [] };
  putAnswer = (userId) => {
    const known = [eva, dana].find((c) => c.userId === userId);
    collaborators = [...collaborators, known ?? { ...dana, userId, name: null, login: null }];
    return json({ elements: collaborators });
  };
  fetchSpy.mockClear();
});
afterEach(() => cleanup());
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`access:${key}`, options);
const calls = (method: string) => fetchSpy.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === method);

function panel(readOnly = false, client = testQueryClient()) {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CollaboratorsPanel chapterId="c1" ownerId="alice-sub" readOnly={readOnly} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

async function pick(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(screen.getByRole('button', { name: t('collaborators.add') }));
  const dialog = await screen.findByRole('dialog', { name: t('collaborators.picker.title') });
  await user.type(within(dialog).getByRole('searchbox'), 'uči');
  const option = await within(dialog).findByRole('button', { name });
  await user.click(option);
  await user.click(within(dialog).getByRole('button', { name: t('collaborators.picker.pick') }));
  return dialog;
}

describe('the collaborators of a chapter (CRS-034)', () => {
  it('lists them with their right and explains what the right means', async () => {
    panel();
    const list = await screen.findByRole('list', { name: t('collaborators.list') });
    expect(list.textContent).toContain('Dana Učitelová');
    // The owner sees the right as a select in the row (#394): "Sdílet" or "Upravovat".
    const right = within(list).getByRole('button', {
      name: new RegExp(t('collaborators.right.label', { name: 'Dana Učitelová' })),
    });
    expect(right.textContent).toContain(t('collaborators.right.option.share'));
    expect(screen.getByText(t('collaborators.intro'))).toBeTruthy();
  });

  it('an empty list says so', async () => {
    collaborators = [];
    panel();
    expect(await screen.findByText(t('collaborators.empty'))).toBeTruthy();
  });

  it('adds a teacher found by name with the right share; the owner and the ones already there are not offered', async () => {
    const user = userEvent.setup();
    panel();
    await screen.findByRole('list', { name: t('collaborators.list') });
    await user.click(screen.getByRole('button', { name: t('collaborators.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('collaborators.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'uči');
    await within(dialog).findByRole('button', { name: /Eva Třetí/ });
    expect(within(dialog).queryByRole('button', { name: /Alice Učitelová/ })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /Dana Učitelová/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: /Eva Třetí/ }));
    await user.click(within(dialog).getByRole('button', { name: t('collaborators.picker.pick') }));
    await waitFor(() => expect(calls('PUT')).toHaveLength(1));
    const [url, init] = calls('PUT')[0]!;
    expect(new URL(String(url), 'https://app').pathname).toBe('/api/chapters/c1/collaborators/eva-sub');
    expect(JSON.parse(String(init?.body))).toEqual({ right: 'share' });
    const list = await screen.findByRole('list', { name: t('collaborators.list') });
    await waitFor(() => expect(list.textContent).toContain('Eva Třetí'));
  });

  it.each([
    ['COLLABORATOR_NOT_TEACHER', {}],
    ['COLLABORATOR_LIMIT_REACHED', { maxCollaborators: 50 }],
  ])('a refusal (%s) is a focused notice that is not a live region', async (code, params) => {
    putAnswer = () => problem(422, 'VALIDATION_FAILED', { errors: [{ parameter: 'userId', code, params }] });
    const user = userEvent.setup();
    panel();
    await screen.findByRole('list', { name: t('collaborators.list') });
    await pick(user, /Eva Třetí/);
    const notice = await screen.findByRole('group', { name: t('collaborators.failed') });
    await waitFor(() => expect(document.activeElement).toBe(notice));
    const text =
      code === 'COLLABORATOR_NOT_TEACHER'
        ? t('collaborators.errors.COLLABORATOR_NOT_TEACHER')
        : t('collaborators.errors.COLLABORATOR_LIMIT_REACHED', { max: 50 });
    expect(notice.textContent).toContain(text);
    expect(
      notice.querySelector('[aria-live="polite"], [aria-live="assertive"], [role="alert"], [role="status"]'),
    ).toBeNull();
  });

  // #465: the add starts with one row; after the 50th add (the button off, the keyboard on the new row) is in
  // CollaboratorsPanel.limit.test.tsx, where the 50 rows are cheap to render.
  it('#724: a search that came back full says there may be more', async () => {
    const user = userEvent.setup();
    panel();
    await screen.findByRole('list', { name: t('collaborators.list') });
    await user.click(screen.getByRole('button', { name: t('collaborators.add') }));
    const dialog = await screen.findByRole('dialog', { name: t('collaborators.picker.title') });
    await user.type(within(dialog).getByRole('searchbox'), 'uči');
    await within(dialog).findByRole('button', { name: /Eva Třetí/ });
    expect(within(dialog).queryByText(/Hledání vrací nejvýš 20 jmen/)).toBeNull();
    await user.clear(within(dialog).getByRole('searchbox'));
    await user.type(within(dialog).getByRole('searchbox'), 'mnoho');
    expect(await within(dialog).findByText(/Hledání vrací nejvýš 20 jmen/)).toBeTruthy();
  });

  it('after an add the keyboard is on "Přidat spolupracovníka"', async () => {
    const user = userEvent.setup({ delay: null });
    panel();
    await screen.findByRole('list', { name: t('collaborators.list') });
    const add = screen.getByRole('button', { name: t('collaborators.add') });
    await pick(user, /Eva Třetí/);
    await waitFor(() => expect(calls('PUT')).toHaveLength(1));
    await waitFor(() => expect(document.activeElement).toBe(add));
    expect(add.hasAttribute('disabled')).toBe(false);
  });

  it('removes after a confirmation; the keyboard goes to the next row, then to "Přidat spolupracovníka"', async () => {
    collaborators = [dana, eva];
    const user = userEvent.setup();
    panel();
    await screen.findByRole('list', { name: t('collaborators.list') });
    await user.click(screen.getByRole('button', { name: t('collaborators.remove.label', { name: 'Dana Učitelová' }) }));
    const dialog = await screen.findByRole('alertdialog', { name: t('collaborators.remove.title') });
    expect(dialog.textContent).toContain(t('collaborators.remove.text', { name: 'Dana Učitelová' }));
    await user.click(within(dialog).getByRole('button', { name: t('collaborators.remove.confirm') }));
    await waitFor(() => expect(calls('DELETE')).toHaveLength(1));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: t('collaborators.remove.label', { name: 'Eva Třetí' }) }),
      ),
    );
    await user.click(screen.getByRole('button', { name: t('collaborators.remove.label', { name: 'Eva Třetí' }) }));
    const again = await screen.findByRole('alertdialog', { name: t('collaborators.remove.title') });
    await user.click(within(again).getByRole('button', { name: t('collaborators.remove.confirm') }));
    expect(await screen.findByText(t('collaborators.empty'))).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: t('collaborators.add') })),
    );
  });
});

describe('ADR 0010 R106, O6 (#394): the right in the row and the co-author’s read-only list', () => {
  it('the owner raises share to edit in the row: PUT { right: edit }, the row says Upravovat, the select keeps the focus', async () => {
    const user = userEvent.setup();
    putAnswer = (userId, body) => {
      collaborators = collaborators.map((c) => (c.userId === userId ? { ...c, right: body['right'] as 'edit' } : c));
      return json({ elements: collaborators });
    };
    panel();
    const list = await screen.findByRole('list', { name: t('collaborators.list') });
    const name = new RegExp(t('collaborators.right.label', { name: 'Dana Učitelová' }));
    await user.click(within(list).getByRole('button', { name }));
    await user.click(await screen.findByRole('option', { name: t('collaborators.right.option.edit') }));
    await waitFor(() => expect(calls('PUT')).toHaveLength(1));
    const [url, init] = calls('PUT')[0]!;
    expect(String(url)).toContain('/api/chapters/c1/collaborators/dana-sub');
    expect(JSON.parse(String(init?.body))).toEqual({ right: 'edit' });
    const select = within(list).getByRole('button', { name });
    await waitFor(() => expect(select.textContent).toContain(t('collaborators.right.option.edit')));
    await waitFor(() => expect(document.activeElement).toBe(select));
  });

  it('a refused change is the focused notice; the row goes back to the server’s right', async () => {
    const user = userEvent.setup();
    putAnswer = () =>
      problem(422, 'VALIDATION_FAILED', { errors: [{ pointer: '/userId', code: 'COLLABORATOR_NOT_TEACHER' }] });
    panel();
    const list = await screen.findByRole('list', { name: t('collaborators.list') });
    const name = new RegExp(t('collaborators.right.label', { name: 'Dana Učitelová' }));
    await user.click(within(list).getByRole('button', { name }));
    await user.click(await screen.findByRole('option', { name: t('collaborators.right.option.edit') }));
    // Titled as a failed change of right, not as a failed add (#394 QA).
    const notice = await screen.findByRole('group', { name: t('collaborators.changeFailed') });
    await waitFor(() => expect(document.activeElement).toBe(notice));
    expect(notice.textContent).toContain(t('collaborators.changeFailed'));
    expect(notice.textContent).not.toContain(t('collaborators.failed'));
    expect(notice.textContent).toContain(t('collaborators.errors.COLLABORATOR_NOT_TEACHER'));
    expect(within(list).getByRole('button', { name }).textContent).toContain(t('collaborators.right.option.share'));
  });

  it('a co-author sees the list read-only (O6): names and rights, no select, no add, no remove', async () => {
    collaborators = [{ ...dana, right: 'edit' }, eva];
    panel(true);
    const list = await screen.findByRole('list', { name: t('collaborators.list') });
    expect(list.textContent).toContain(t('collaborators.right.edit'));
    expect(list.textContent).toContain(t('collaborators.right.share'));
    expect(screen.getByText(t('collaborators.readOnly'))).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(calls('PUT').concat(calls('DELETE'))).toHaveLength(0);
  });
});

describe('one request per press, and a refusal is said', () => {
  it('removing a collaborator', async () => {
    const user = userEvent.setup();
    panel();
    await screen.findByRole('list', { name: t('collaborators.list') });
    await user.click(screen.getByRole('button', { name: t('collaborators.remove.label', { name: 'Dana Učitelová' }) }));
    await screen.findByRole('alertdialog');
    const button = () =>
      within(screen.getByRole('alertdialog')).getByRole('button', { name: t('collaborators.remove.confirm') });
    const writes = heldWrites();
    fireEvent.click(button());
    fireEvent.click(button());
    await waitFor(() => expect(writes.sent).toHaveLength(1));
    await writes.refuse();
    expect(await screen.findByText(i18n.t('errors:NOT_PERMITTED'))).toBeTruthy();
    expect(writes.sent).toHaveLength(1);
  });
});

describe('removing a collaborator takes their course grants from the chapter', () => {
  it('says that students lose it, and the grants beside the panel are read again', async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    const key = getListChapterAccessGrantsQueryKey('c1');
    client.setQueryData(key, []);
    panel(false, client);
    await user.click(
      await screen.findByRole('button', { name: t('collaborators.remove.label', { name: 'Dana Učitelová' }) }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: t('collaborators.remove.title') });
    expect(dialog.textContent).toContain(t('collaborators.remove.text', { name: 'Dana Učitelová' }));
    await user.click(within(dialog).getByRole('button', { name: t('collaborators.remove.confirm') }));
    await waitFor(() => expect(client.getQueryState(key)?.isInvalidated).toBe(true));
  });
});

describe('before a collaborator is removed: which courses lose the chapter (CRS-049)', () => {
  const dialog = async () => {
    const user = userEvent.setup();
    panel();
    await user.click(
      await screen.findByRole('button', { name: t('collaborators.remove.label', { name: 'Dana Učitelová' }) }),
    );
    return { user, dialog: await screen.findByRole('alertdialog') };
  };
  const says = (box: HTMLElement, text: string) => waitFor(() => expect(box.textContent).toContain(text));

  it('names each course with its students, and the students altogether', async () => {
    impact = {
      students: 3,
      everyone: true,
      courses: [
        { courseId: 'k1', name: 'Mozek', students: 2, everyone: false },
        { courseId: 'k2', name: 'Srdce', students: 0, everyone: false },
        { courseId: 'k3', name: 'Plíce', students: 0, everyone: true },
      ],
    };
    const { dialog: box } = await dialog();
    await says(box, t('collaborators.remove.impact.course', { name: 'Mozek', count: 2 }));
    expect(box.textContent).toContain(t('collaborators.remove.impact.courseNone', { name: 'Srdce' }));
    expect(box.textContent).toContain(t('collaborators.remove.impact.courseEveryone', { name: 'Plíce' }));
    // With a course open to all signed-in no total is claimed.
    expect(box.textContent).not.toContain(t('collaborators.remove.impact.total', { count: 3 }));
  });

  it('says that no course loses it', async () => {
    const { dialog: box } = await dialog();
    await says(box, t('collaborators.remove.impact.none'));
  });

  it('the removal does not wait for the number', async () => {
    impact = 'never';
    const { user, dialog: box } = await dialog();
    await says(box, t('collaborators.remove.impact.loading'));
    await user.click(within(box).getByRole('button', { name: t('collaborators.remove.confirm') }));
    await waitFor(() => expect(calls('DELETE')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('an unread answer is said and does not hold the removal', async () => {
    impact = 'fail';
    const { user, dialog: box } = await dialog();
    await says(box, t('collaborators.remove.impact.unknown'));
    await user.click(within(box).getByRole('button', { name: t('collaborators.remove.confirm') }));
    await waitFor(() => expect(calls('DELETE')).toHaveLength(1));
  });
});
