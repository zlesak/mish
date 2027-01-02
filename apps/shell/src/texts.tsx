// The texts of one page or part of the shell are a catalogue of their own, loaded with it and never with another page
// (#818): `profile`, `landing`, `info`, `tour`, and `study` for "Moje studium" (the profile and the student's overview).
import { useCallback, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { hasCatalog, useCatalogs, type I18n } from '@mish/i18n';
import { newFaultCode } from './errors/faultCode';
import { PageFailed } from './errors/PartFailed';
import { reportBoundaryError } from './observability/rum';
import { paths } from './paths';

/** The catalogues of the page at `path` (bootstrap.tsx asks for them beside the shell's own). */
export const pageTexts = (path: string): string[] =>
  ({
    [paths.landing]: ['landing'],
    [paths.info]: ['info'],
    [paths.profile]: ['profile', 'study'],
    [paths.people]: ['people'],
    [paths.person]: ['people'],
    [paths.useSummary]: ['usage'],
  })[path] ?? [];

/** A catalogue that a page shows a failure of itself: the bar over the page offers no second retry for it. */
export const ownFailure = (i18n: I18n, namespace: string) =>
  ['landing', 'info', 'profile', 'study', 'dashboard', 'people', 'usage'].includes(namespace) &&
  !hasCatalog(i18n, namespace);

/** For real-user monitoring: a catalogue that did not arrive is a file of the release that did not. */
export const reportMissing = (faultCode?: string) =>
  reportBoundaryError(Object.assign(new Error('catalogue not loaded'), { name: 'ChunkLoadError' }), faultCode);

/**
 * A page, or a part of one, that shows nothing before its texts are here. One whose catalogue did not arrive is like
 * one whose file did not: it says so and offers a reload (`failed`), never its keys. `code` starts the page's own file
 * beside the texts, not after them.
 */
export function WithTexts({
  namespaces,
  code,
  failed,
  children,
}: {
  namespaces: string[];
  code?: () => Promise<unknown>;
  failed?: ReactNode;
  children: ReactNode;
}) {
  // A file that does not come is said by the page's `lazyOr`.
  // eslint-disable-next-line mish/no-dropped-rejection -- said by the page, see above
  code?.().catch(() => undefined);
  const { key } = useLocation();
  // A whole page that says so shows the code reported with it; a part of a page says none (`failed`).
  const [faultCode] = useState(newFaultCode);
  const paged = failed === undefined;
  const report = useCallback(() => reportMissing(paged ? faultCode : undefined), [paged, faultCode]);
  return useCatalogs(namespaces, key, report) ? children : (failed ?? <PageFailed code={faultCode} />);
}
