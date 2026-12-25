// Build step (VO-06, #116): renders the public landing page in Czech into dist/index.html, so the first paint of "/"
// needs no JavaScript. Bundled by rsbuild.prerender.config.ts (same CSS Modules names as the app build) and run by
// `pnpm build` after the app build. Links the build stylesheets the landing needs from the head (the app's CSS comes
// with its JS, too late for this first paint) and checks the result: every class is defined there, no inline code.
import './prerender-env';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { renderToString } from 'react-dom/server';
import { StaticRouter } from 'react-router';
import { configureAuth, type OidcPort } from '@mish/auth';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import { authSettings } from '../auth/config';
import { inlineCode, injectLanding, pickStylesheets, unknownClasses } from './inject';
import { LandingPage } from './LandingPage';

const dist = path.resolve(process.cwd(), 'dist');

// The visitor is unknown at build time: the header renders as during session restore (the same as for a visitor).
const never = () => new Promise<never>(() => undefined);
const inert: OidcPort = {
  signinUrl: never,
  completeSignin: never,
  refresh: never,
  signoutUrl: never,
  clearStaleState: async () => undefined,
};
configureAuth(authSettings('https://prerender.invalid'), {
  port: inert,
  navigate: () => undefined,
  popupSignin: never,
  silentSignin: never,
});

const i18n = await createI18n({ language: 'cs', namespaces: ['shell', 'landing'] });
const markup = renderToString(
  <I18nextProvider i18n={i18n}>
    {/* As in Root (#491); on the server React Aria would fall back to en-US. */}
    <AppLocaleProvider>
      <StaticRouter location="/">
        <LandingPage />
      </StaticRouter>
    </AppLocaleProvider>
  </I18nextProvider>,
);

const cssDir = path.join(dist, 'static/css');
const sheets = readdirSync(cssDir, { recursive: true })
  .map(String)
  .filter((file) => file.endsWith('.css'))
  .map((file) => ({
    href: `/static/css/${file.split(path.sep).join('/')}`,
    css: readFileSync(path.join(cssDir, file), 'utf8'),
  }));
const stylesheets = pickStylesheets(markup, sheets);
const linked = sheets
  .filter((sheet) => stylesheets.includes(sheet.href))
  .map((sheet) => sheet.css)
  .join('\n');
const problems = [
  ...unknownClasses(markup, linked).map((name) => `class "${name}" is not in the linked CSS`),
  ...inlineCode(markup).map((found) => `inline code ${found} (CSP)`),
];
if (problems.length > 0) throw new Error(`prerender of the landing page failed:\n  ${problems.join('\n  ')}`);

const index = path.join(dist, 'index.html');
const t = i18n.getFixedT('cs', 'shell');
writeFileSync(
  index,
  injectLanding(readFileSync(index, 'utf8'), markup, stylesheets, {
    title: `${t('app.name')} – ${t('home.title')}`,
    description: i18n.t('landing:description'),
    noscript: t('noscript'),
  }),
);
console.log(
  `prerender: landing page in ${path.relative(process.cwd(), index)} (${markup.length} chars, CSS ${stylesheets.join(' ')})`,
);
