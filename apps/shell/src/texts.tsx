// The texts of one page or part of the shell are a catalogue of their own, loaded with it and never with another page
// (#818): `profile`, `landing`, `info` and `tour`.
import type { ReactNode } from 'react';
import { useTranslation, type I18n } from '@mish/i18n';
import { PageFailed } from './errors/PartFailed';
import { paths } from './paths';

/** The catalogue of the page at `path` (bootstrap.tsx asks for it beside the shell's own). */
export const pageTexts = (path: string): string[] =>
  ({ [paths.landing]: ['landing'], [paths.info]: ['info'], [paths.profile]: ['profile'] })[path] ?? [];

/** Whether the texts are here, in the language in use or in the one it falls back to. */
export const arrived = (i18n: I18n, namespace: string) =>
  i18n.languages.some((language) => i18n.hasResourceBundle(language, namespace));

/**
 * A page that shows nothing before its texts are here. One whose catalogue did not arrive is a page whose file did not:
 * it says so and offers a reload, never its keys. `code` starts the page's own file beside the texts, not after them.
 */
export function WithTexts({
  namespace,
  code,
  children,
}: {
  namespace: string;
  code?: () => Promise<unknown>;
  children: ReactNode;
}) {
  // A file that does not come is said by the page's `lazyOr`.
  code?.().catch(() => undefined);
  const { i18n } = useTranslation(namespace);
  return arrived(i18n, namespace) ? children : <PageFailed />;
}
