// @vitest-environment jsdom
// The start-up wiring that nothing else runs: what bootstrap hands to @mish/auth.
import { expect, it, vi } from 'vitest';
import type { AuthSettings } from '@mish/auth';
import type { I18n } from '@mish/i18n';

const configureAuth = vi.fn<(settings: AuthSettings) => void>();
const render = vi.fn();
vi.mock('@mish/auth', async (original) => ({
  ...(await original<typeof import('@mish/auth')>()),
  configureAuth,
  startAuth: async () => undefined,
}));
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render }) }));
vi.mock('@mish/flags/web', async (original) => ({
  ...(await original<typeof import('@mish/flags/web')>()),
  initWebFlags: async () => undefined,
}));
vi.mock('../src/observability/rum', () => ({ startShellRum: async () => undefined }));

it('the button of a page another person took over says it in the language of the app', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  await import('../src/bootstrap');
  await vi.waitFor(() => expect(render).toHaveBeenCalled(), { timeout: 20_000 });
  expect(configureAuth.mock.calls[0]![0].reloadText?.(false)).toBe('Přihlásil se někdo jiný. Načíst stránku znovu');
  expect(configureAuth.mock.calls[0]![0].reloadText?.(true)).toBe('Odhlásili jste se. Načíst stránku znovu');
}, 30_000);

it('tells the sign-in the language of the app (NAV-020)', async () => {
  vi.resetModules();
  render.mockClear();
  configureAuth.mockClear();
  document.body.innerHTML = '<div id="root"></div>';
  await import('../src/bootstrap');
  await vi.waitFor(() => expect(render).toHaveBeenCalled(), { timeout: 20_000 });
  const { language } = configureAuth.mock.calls[0]![0];
  expect(language?.()).toBe('cs');
  const { i18n } = (render.mock.calls[0]![0] as { props: { i18n: I18n } }).props;
  await i18n.changeLanguage('en');
  expect(language?.()).toBe('en');
}, 30_000);

// #818: the texts of the page opened are there before the first render, so the pre-rendered page is not replaced by
// an empty one, and the page does not wait for them.
it.each([
  ['/', ['landing']],
  ['/info', ['info']],
  ['/profile', ['profile', 'study']],
])(
  'asks for the texts of %s beside those of the shell',
  async (path, namespaces) => {
    vi.resetModules();
    render.mockClear();
    window.history.replaceState(null, '', path);
    document.body.innerHTML = '<div id="root"></div>';
    await import('../src/bootstrap');
    await vi.waitFor(() => expect(render).toHaveBeenCalled(), { timeout: 20_000 });
    const { i18n } = (render.mock.calls[0]![0] as { props: { i18n: I18n } }).props;
    for (const namespace of namespaces) expect(i18n.hasResourceBundle('cs', namespace), namespace).toBe(true);
  },
  30_000,
);

// The landing page's file is asked for before the first render: its pre-rendered markup gives way to the page itself.
it('renders only once the landing page is here', async () => {
  vi.resetModules();
  render.mockClear();
  window.history.replaceState(null, '', '/');
  document.body.innerHTML = '<div id="root"></div>';
  let here = false;
  vi.doMock('../src/landing/LandingPage', async () => {
    await new Promise((done) => setTimeout(done, 100));
    here = true;
    return { LandingPage: () => null };
  });
  await import('../src/bootstrap');
  await vi.waitFor(() => expect(render).toHaveBeenCalled(), { timeout: 20_000 });
  expect(here).toBe(true);
}, 30_000);

// A landing page whose file does not come is the page's to say: the application starts all the same.
it('renders also when the landing page does not come', async () => {
  vi.resetModules();
  render.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  window.history.replaceState(null, '', '/');
  document.body.innerHTML = '<div id="root"></div>';
  vi.doMock('../src/landing/LandingPage', () => {
    throw new Error('Loading chunk failed.');
  });
  await import('../src/bootstrap');
  await vi.waitFor(() => expect(render).toHaveBeenCalled(), { timeout: 20_000 });
}, 30_000);

// #911: the first render takes the pre-rendered page over without losing the place of the keyboard.
it('leaves the focus on the link of the pre-rendered page that had it', async () => {
  vi.resetModules();
  render.mockClear();
  window.history.replaceState(null, '', '/');
  const page = '<main><a href="/sign-in">Start</a></main>';
  document.body.innerHTML = `<div id="root"><div data-prerendered="">${page}</div></div>`;
  vi.doMock('../src/landing/LandingPage', () => ({ LandingPage: () => null }));
  render.mockImplementationOnce(() => void (document.getElementById('root')!.innerHTML = page));
  document.querySelector('a')!.focus();
  await import('../src/bootstrap');
  await vi.waitFor(() => expect(render).toHaveBeenCalled(), { timeout: 20_000 });
  expect(document.activeElement).toBe(document.querySelector('a'));
}, 30_000);

// NAV-031: the links are watched before the first render, so one of the pre-rendered page asks too.
it('catches a link out of MISH from the start', async () => {
  vi.resetModules();
  render.mockClear();
  window.history.replaceState(null, '', '/');
  document.body.innerHTML = '<div id="root"><a href="https://www.example.org/">odkaz</a></div>';
  await import('../src/bootstrap');
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  document.querySelector('a')!.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
}, 30_000);
