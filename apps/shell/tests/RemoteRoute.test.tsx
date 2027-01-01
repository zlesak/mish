// @vitest-environment jsdom
// #756: a remote's loading page and failed page: the focus, the reload offered when it takes long, and what the message
// says (the part did not load, or something went wrong while it was shown).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configureAuth } from '@mish/auth';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { CookieNotice } from '../src/cookies/CookieNotice';
import { createEventBus } from '../src/events';
import { NavigationFocusRequest } from '../src/layout/navigationFocus';
import { PageLoading } from '../src/layout/PageLoading';
import { lazyRemote, RemoteRoute } from '../src/RemoteRoute';
import { reportBoundaryError } from '../src/observability/rum';
import { fakeKeycloak } from './auth';

vi.mock('../src/observability/rum', () => ({ reportBoundaryError: vi.fn() }));
const flags = vi.hoisted(() => ({ rum: true }));
vi.mock('@mish/flags/web', async (importOriginal) => {
  const original = await importOriginal<typeof import('@mish/flags/web')>();
  return { ...original, flagValue: (name: Parameters<typeof original.flagValue>[0]) => name !== 'rum' || flags.rum };
});
// Read from storage every time: the cookie bar is there again in the next test.
vi.mock('../src/prefs/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/prefs/storage')>()),
  createStore: <T,>(initial: () => T) => {
    const listeners = new Set<() => void>();
    return {
      get: initial,
      set: () => listeners.forEach((listener) => listener()),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    };
  },
}));

let i18n: I18n;
const t = (key: string) => i18n.t(`shell:${key}`);
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' }, fakeKeycloak(null).environment);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type Module = { default: ComponentType<RemoteAppProps> };
const page: ComponentType<RemoteAppProps> = ({ Page }) => <Page title="Kurz">content</Page>;

let navigate: NavigateFunction;
function Nav() {
  const own = useNavigate();
  useEffect(() => {
    navigate = own;
  }, [own]);
  return null;
}

function open(remote: ComponentType<RemoteAppProps>, state?: unknown) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[{ pathname: '/courses/c1', state }]}>
        <NavigationFocusRequest />
        <Nav />
        {/* The boundary above the shell's routes (SlowStep.tsx). */}
        <Suspense fallback={<PageLoading />}>
          <RemoteRoute name="courses" remote={remote} events={createEventBus()} />
        </Suspense>
        <CookieNotice />
      </MemoryRouter>
    </I18nextProvider>,
  );
}

/** A remote whose code arrives, or fails, when the test says so. */
function held() {
  let arrive!: (module: Module) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<Module>((resolve, reject) => {
    arrive = resolve;
    fail = reject;
  });
  return { remote: lazyRemote(() => promise), arrive, fail };
}

const accept = () => fireEvent.click(screen.getByRole('button', { name: t('cookies.ok') }));
const heading = () => screen.getByRole('heading', { level: 1 });

describe('"Rozumím" on a page that is still loading (#756)', () => {
  it('leaves the focus on the content when the page arrives', async () => {
    const { remote, arrive } = held();
    open(remote);
    accept();
    expect(document.activeElement).toBe(screen.getByRole('main'));
    await act(async () => arrive({ default: page }));
    expect(heading().textContent).toBe('Kurz');
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('puts the focus on the heading of the message when the page does not load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { remote, fail } = held();
    open(remote);
    accept();
    await act(async () => fail(new Error('Loading chunk 3 failed.')));
    expect(document.activeElement).toBe(heading());
  });

  it('"Rozumím" on a page of an error gives the focus to its heading', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { remote, fail } = held();
    open(remote);
    await act(async () => fail(new Error('Loading chunk 3 failed.')));
    accept();
    expect(document.activeElement).toBe(heading());
  });
});

describe('a remote that takes long (#756)', () => {
  it('gets the shell’s waiting content for its own pages', () => {
    open(({ Page, Waiting }) => <Page title="Kurz">{Waiting ? <Waiting label="stránka" /> : null}</Page>);
    expect(within(screen.getByRole('main')).getByRole('status').textContent).toBe('stránka');
  });

  it('says so and offers a reload', async () => {
    vi.useFakeTimers();
    open(held().remote);
    expect(screen.queryByRole('button', { name: t('error.retry') })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(within(screen.getByRole('main')).getByRole('status').textContent).toBe(i18n.t('common:lazySlow'));
    expect(screen.getByRole('button', { name: t('error.retry') })).toBeDefined();
  });
});

describe('the message of a remote that failed (#756)', () => {
  const failed = async (remote: ComponentType<RemoteAppProps>) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await act(async () => void open(remote));
    return heading().textContent;
  };
  const renders = (error: Error) =>
    lazyRemote(() =>
      Promise.resolve({
        default: () => {
          throw error;
        },
      }),
    );

  it('an error while the page is shown: something went wrong, not that the part did not load', async () => {
    expect(await failed(renders(new TypeError('chapters.filter is not a function')))).toBe(t('error.title'));
    expect(screen.getByText(t('error.text'))).toBeDefined();
    expect(screen.queryByText(t('remote.failed'))).toBeNull();
  });

  it('a chunk of the remote that does not arrive: the part did not load (#667)', async () => {
    const Chunk = lazy(() => Promise.reject(Object.assign(new Error('chunk 3'), { name: 'ChunkLoadError' })));
    const remote = lazyRemote(() => Promise.resolve({ default: () => <Chunk /> }));
    expect(await failed(remote)).toBe(t('remote.failedTitle'));
  });

  it('an error right after a save says that the changes are saved', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await act(async () => void open(renders(new TypeError('x')), { savedAt: Date.now() - 1000 }));
    expect(heading().textContent).toBe(t('error.title'));
    expect(screen.getByText(t('error.textSaved'))).toBeDefined();
    expect(t('error.textSaved')).not.toBe('error.textSaved');
  });

  it('an earlier part that did not load does not make a later error one that did not load', async () => {
    const Chunk = lazy(() => Promise.reject(Object.assign(new Error('chunk 3'), { name: 'ChunkLoadError' })));
    await failed(lazyRemote(() => Promise.resolve({ default: () => <Chunk /> })));
    cleanup();
    expect(await failed(renders(new TypeError('x')))).toBe(t('error.title'));
  });

  it('the import resolves with no page (a second import after a failed preload): the part did not load', async () => {
    expect(await failed(lazyRemote(() => Promise.resolve({} as Module)))).toBe(t('remote.failedTitle'));
  });

  it('the remote itself does not load, whatever the error: the part did not load', async () => {
    expect(await failed(lazyRemote(() => Promise.reject(new TypeError('Failed to fetch'))))).toBe(
      t('remote.failedTitle'),
    );
  });
});

// #821: the failed view belongs to the address it came at.
describe('a remote that failed, left by Back', () => {
  it('is tried again: the page before it is shown', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Detail = lazy(() => Promise.reject(new Error('Loading chunk 3 failed.')));
    const Courses: ComponentType<RemoteAppProps> = ({ Page }) =>
      useLocation().pathname === '/courses/c1' ? <Page title="Kurz">content</Page> : <Detail />;
    await act(async () => void open(Courses));
    expect(heading().textContent).toBe('Kurz');
    await act(async () => void navigate('/courses/c2'));
    expect(heading().textContent).toBe(t('error.title'));
    // A change of the query or the fragment alone is the same page: its view stays and nothing is tried again.
    const view = heading();
    vi.mocked(reportBoundaryError).mockClear();
    await act(async () => void navigate('/courses/c2?q=a'));
    await act(async () => void navigate('/courses/c2?q=a#part'));
    expect(heading()).toBe(view);
    expect(reportBoundaryError).not.toHaveBeenCalled();
    // To the same code again: it fails again, and says so again.
    await act(async () => void navigate('/courses/c3'));
    expect(heading().textContent).toBe(t('error.title'));
    await act(async () => void navigate(-4));
    expect(heading().textContent).toBe('Kurz');
    // The keyboard goes to the page, as after any step (NAV-017).
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });
});

describe('#993: the code of a fault at a remote', () => {
  const crashed: ComponentType<RemoteAppProps> = () => {
    throw new TypeError('x is undefined');
  };
  const absent = () => lazyRemote(() => Promise.reject(new Error('chunk')));

  it.each([
    ['a crashed remote', () => crashed],
    ['a remote that did not load', absent],
  ])('%s: the page shows the code that was reported', async (_, remote) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    open(remote());
    await vi.waitFor(() => expect(document.querySelector('code')).not.toBeNull(), { timeout: 5000 });
    expect(reportBoundaryError).toHaveBeenLastCalledWith(
      expect.any(Error),
      document.querySelector('code')!.textContent,
    );
  });

  it('with the rum flag off there is no report to find, and no code', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    flags.rum = false;
    open(crashed);
    await vi.waitFor(() => expect(document.querySelector('svg')).not.toBeNull(), { timeout: 5000 });
    expect(document.querySelector('code')).toBeNull();
    expect(reportBoundaryError).toHaveBeenLastCalledWith(expect.any(Error), undefined);
    flags.rum = true;
  });
});
