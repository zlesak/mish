// @vitest-environment jsdom
// "Přidat zpřístupnění" without an app (#1012): what is sent for a group and a student and for the days from and until,
// a lost answer with a repeated request, access that is there already, a refusal and an ended sign-in.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mish/api-client';
import type { AccessGrantInput } from '@mish/api-client/chapters';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import { showToast } from '@mish/ui/toast';
import AccessForm from '../src/AccessForm';

// The app's sign-in is not part of these tests: requests go straight to the stubbed fetch.
vi.mock('../../auth/src/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));
vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
/** An admin's list of groups carries their owners' names (CRS-043). */
let ownerName: string | undefined;
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/groups')
    return json({ total: 1, page: 0, elements: [{ id: 'g1', name: 'Kroužek', ownerName }] });
  return json([{ id: 's1', name: 'Erik Novák', login: 'erik' }]);
});

const refused = (status: number, code: string, errors?: ApiError['errors']) =>
  new ApiError({ type: 'about:blank', title: code, status, code, ...(errors ? { errors } : {}) });
const lost = () => new TypeError('Failed to fetch');

type Grant = AccessGrantInput & { id: string; creatorId?: string; origin?: { type: string } };
let grants: Grant[];
const sent: { input: AccessGrantInput; key: string }[] = [];
const accept = async (input: AccessGrantInput, options: RequestInit) => {
  sent.push({ input, key: new Headers(options.headers).get('Idempotency-Key') ?? '' });
  const grant = { ...input, id: `gr${sent.length}`, creatorId: 'me' };
  grants = [...grants, grant];
  return grant;
};
const create = vi.fn(accept);
const list = vi.fn(async () => grants);
const onAdded = vi.fn();
const onUnanswered = vi.fn();

let i18n: I18n;
beforeAll(async () => {
  vi.stubEnv('TZ', 'Europe/Prague');
  vi.stubGlobal('fetch', fetchSpy);
  i18n = await createI18n({ namespaces: ['access'] });
  await i18n.changeLanguage('cs');
  await import('@mish/ui/select-dialog');
}, 60_000);
beforeEach(() => {
  ownerName = undefined;
  grants = [];
  sent.length = 0;
  vi.clearAllMocks();
  create.mockReset().mockImplementation(accept);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const t = (key: string, values?: Record<string, unknown>) => i18n.t(`access:${key}`, values ?? {});

function form() {
  const user = userEvent.setup();
  render(
    <I18nextProvider i18n={i18n}>
      <AppLocaleProvider>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter>
            <AccessForm
              id="f"
              create={create}
              list={list}
              known={[]}
              userId="me"
              groupsHref="/groups"
              onAdded={onAdded}
              onUnanswered={onUnanswered}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </AppLocaleProvider>
    </I18nextProvider>,
  );
  const kind = async (name: 'all' | 'group' | 'user') => {
    await user.click(screen.getByRole('button', { name: new RegExp(t('add.kind')) }));
    await user.click(await screen.findByRole('option', { name: t(`add.kinds.${name}`) }));
  };
  const group = async () => {
    await kind('group');
    await user.click(await screen.findByRole('button', { name: new RegExp(t('add.group.label')) }));
    await user.click(await screen.findByRole('option', { name: 'Kroužek' }));
  };
  const student = async () => {
    await kind('user');
    await user.click(screen.getByRole('button', { name: t('add.student.button') }));
    await user.type(await screen.findByRole('searchbox'), 'eri');
    await user.click(await screen.findByRole('button', { name: /Erik Novák/ }));
    await user.click(screen.getByRole('button', { name: t('picker.pick') }));
  };
  const day = (which: 'from' | 'to', value: string) => user.type(screen.getByLabelText(t(`add.${which}`)), value);
  const send = () => user.click(screen.getByRole('button', { name: t('add.submit') }));
  return { user, kind, group, student, day, send };
}
const added = () => waitFor(() => expect(onAdded).toHaveBeenCalled());
const alertText = async () => (await screen.findByRole('alert')).textContent;

describe('what is sent', () => {
  it('everybody, without days: a target only', async () => {
    const f = form();
    await f.kind('all');
    await f.send();
    await added();
    expect(sent.map((s) => s.input)).toEqual([{ target: { type: 'all-authenticated' } }]);
    expect(onAdded).toHaveBeenCalledExactlyOnceWith();
    expect(showToast).toHaveBeenCalledExactlyOnceWith({ tone: 'success', title: t('add.done') });
  });

  it('a group from a day, without an end', async () => {
    const f = form();
    await f.group();
    await f.day('from', '2027-03-01');
    await f.send();
    await added();
    expect(sent.map((s) => s.input)).toEqual([
      { target: { type: 'group', groupId: 'g1' }, validFrom: '2027-02-28T23:00:00.000Z' },
    ]);
    expect(onAdded).toHaveBeenCalledExactlyOnceWith();
  });

  it('a student until the end of a day, in summer time; the list is told their name', async () => {
    const f = form();
    await f.student();
    await f.day('to', '2027-06-15');
    await f.send();
    await added();
    expect(sent.map((s) => s.input)).toEqual([
      { target: { type: 'user', userId: 's1' }, validTo: '2027-06-15T21:59:59.999Z' },
    ]);
    expect(onAdded).toHaveBeenCalledExactlyOnceWith('s1', 'Erik Novák');
  });

  it('one day, over the change to summer time: its first and last instant', async () => {
    const f = form();
    await f.kind('all');
    await f.day('from', '2027-03-28');
    await f.day('to', '2027-03-28');
    await f.send();
    await added();
    expect(sent[0]?.input).toMatchObject({
      validFrom: '2027-03-27T23:00:00.000Z',
      validTo: '2027-03-28T21:59:59.999Z',
    });
  });

  it('the days are those of the time zone of the browser', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    const f = form();
    await f.kind('all');
    await f.day('from', '2027-01-10');
    await f.day('to', '2027-01-10');
    await f.send();
    await added();
    vi.stubEnv('TZ', 'Europe/Prague');
    expect(sent[0]?.input).toMatchObject({
      validFrom: '2027-01-10T05:00:00.000Z',
      validTo: '2027-01-11T04:59:59.999Z',
    });
  });
});

describe('what is not sent', () => {
  it('without a target', async () => {
    const f = form();
    await f.send();
    // The placeholder of the select says the same words; the error is their second place.
    await waitFor(() => expect(screen.getAllByText(t('add.kindPlaceholder')).length).toBeGreaterThan(1));
    expect(sent).toHaveLength(0);
  });

  it.each([
    ['group', 'add.group.required'],
    ['user', 'add.student.required'],
  ] as const)('a %s that is not chosen', async (kind, message) => {
    const f = form();
    await f.kind(kind);
    await f.send();
    expect(await screen.findByText(t(message))).toBeTruthy();
    expect(sent).toHaveLength(0);
    expect(list).not.toHaveBeenCalled();
  });

  it('"until" before "from"', async () => {
    const f = form();
    await f.kind('all');
    await f.day('from', '2027-06-15');
    await f.day('to', '2027-06-01');
    await f.send();
    expect(await screen.findByText(t('add.order'))).toBeTruthy();
    expect(sent).toHaveLength(0);
  });

  it('offline', async () => {
    const f = form();
    await f.kind('all');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await f.send();
    expect(await alertText()).toBe(t('offline'));
    expect(list).not.toHaveBeenCalled();
  });
});

describe('a date begun and not finished', () => {
  // jsdom keeps no half typed date; like a browser it leaves the value empty, and only `validity` tells.
  const half = (which: 'from' | 'to') => {
    const field = screen.getByLabelText<HTMLInputElement>(t(`add.${which}`));
    Object.defineProperty(field, 'validity', { configurable: true, get: () => ({ badInput: true }) });
    return field;
  };

  it.each(['from', 'to'] as const)(
    'in "%s": nothing is sent, the field says so and takes the keyboard',
    async (day) => {
      const f = form();
      await f.kind('all');
      const field = half(day);
      await f.send();
      const message = i18n.t('common:date.unfinished');
      expect(await alertText()).toBe(message);
      expect(document.activeElement).toBe(field);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')).toContain(`f-${day}-error`);
      expect(list).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    },
  );

  // Chromium takes a year typed halfway as a whole date: "202" is the year 0202, and `validity` says nothing.
  it.each(['from', 'to'] as const)('a year not typed to the end in "%s" is the same', async (day) => {
    const f = form();
    await f.kind('all');
    await f.day(day, '0202-03-05');
    await f.send();
    expect(await alertText()).toBe(i18n.t('common:date.unfinished'));
    expect(document.activeElement).toBe(screen.getByLabelText(t(`add.${day}`)));
    expect(list).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('emptied again, the field means no limit', async () => {
    const f = form();
    await f.kind('all');
    const field = half('to');
    await f.send();
    Reflect.deleteProperty(field, 'validity');
    await f.send();
    await added();
    expect(sent.map((s) => s.input)).toEqual([{ target: { type: 'all-authenticated' } }]);
  });
});

describe('access that is there, lost answers and refusals', () => {
  it('access that the list has already is said to be there', async () => {
    grants = [{ id: 'old', target: { type: 'all-authenticated' } }];
    create.mockImplementationOnce(async () => grants[0]! as Grant & { creatorId: string });
    const f = form();
    await f.kind('all');
    await f.send();
    await added();
    expect(showToast).toHaveBeenCalledExactlyOnceWith({ tone: 'info', title: t('add.already') });
  });

  it('a lost answer of a grant the list shows ends as added', async () => {
    create.mockImplementationOnce(async (input) => {
      grants = [{ ...input, id: 'new', creatorId: 'me' }];
      throw lost();
    });
    const f = form();
    await f.kind('all');
    await f.send();
    await added();
    expect(showToast).toHaveBeenCalledExactlyOnceWith({ tone: 'success', title: t('add.done') });
    expect(onUnanswered).not.toHaveBeenCalled();
  });

  it.each([
    ['somebody else', { creatorId: 'bob' }],
    ['a course', { origin: { type: 'course' } }],
    ['other days', { validTo: '2027-01-01T22:59:59.999Z' }],
  ] as const)('a new grant of %s is not the one of this try', async (_, other) => {
    create.mockImplementationOnce(async (input) => {
      grants = [{ ...input, id: 'new', creatorId: 'me', ...other }];
      throw lost();
    });
    const f = form();
    await f.kind('all');
    await f.send();
    expect(await alertText()).toBe(t('add.unknown'));
    expect(onUnanswered).toHaveBeenCalledTimes(1);
    expect(onAdded).not.toHaveBeenCalled();
  });

  it('sent again after a lost answer: the same key and body, one success', async () => {
    const f = form();
    await f.group();
    create.mockImplementationOnce(async (input, options) => {
      sent.push({ input, key: new Headers(options.headers).get('Idempotency-Key') ?? '' });
      throw lost();
    });
    await f.send();
    expect(await alertText()).toBe(t('add.unknown'));
    await f.send();
    await added();
    expect(sent).toHaveLength(2);
    expect(sent[0]?.key).toBeTruthy();
    expect(sent[1]?.key).toBe(sent[0]?.key);
    expect(sent[1]?.input).toEqual(sent[0]?.input);
    expect(showToast).toHaveBeenCalledExactlyOnceWith({ tone: 'success', title: t('add.done') });
  });

  it('a refusal is said as it is, and nothing counts as added', async () => {
    create.mockRejectedValueOnce(refused(403, 'NOT_PERMITTED'));
    const f = form();
    await f.kind('all');
    await f.send();
    expect(await alertText()).toBe(i18n.t('errors:NOT_PERMITTED'));
    expect(onAdded).not.toHaveBeenCalled();
    expect(onUnanswered).not.toHaveBeenCalled();
  });

  it('a group deleted meanwhile has to be chosen again', async () => {
    create.mockRejectedValueOnce(refused(422, 'VALIDATION_FAILED', [{ code: 'GROUP_NOT_FOUND' }]));
    const f = form();
    await f.group();
    await f.send();
    expect(await screen.findByText(t('add.groupGone'))).toBeTruthy();
    await f.send();
    expect(await screen.findByText(t('add.group.required'))).toBeTruthy();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['401', refused(401, 'UNAUTHENTICATED')],
    ['another user signed in', Object.assign(new Error('changed'), { name: 'SessionUserChangedError' })],
  ])('no longer signed in (%s): not added and not said to be unknown', async (_, error) => {
    create.mockRejectedValueOnce(error);
    const f = form();
    await f.kind('all');
    await f.send();
    expect(await alertText()).not.toBe(t('add.unknown'));
    expect(onAdded).not.toHaveBeenCalled();
    expect(onUnanswered).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe('whose a group is', () => {
  it('is said with its name where the list of groups carries the owner', async () => {
    ownerName = 'Eva Nová';
    const { user, kind } = form();
    await kind('group');
    await user.click(await screen.findByRole('button', { name: new RegExp(t('add.group.label')) }));
    expect(
      await screen.findByRole('option', { name: t('add.group.ownedBy', { name: 'Kroužek', owner: 'Eva Nová' }) }),
    ).toBeTruthy();
  });
});
