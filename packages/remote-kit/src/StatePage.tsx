import type { ComponentType, ReactNode } from 'react';
import { useHeadingFocusWhen, type PageStateKind } from '@mish/ui/page';
import { ErrorLayout, type ErrorLayoutProps } from './ErrorLayout';

/** The part of the page template (`RemotePageProps`) a state page needs. */
export type StatePageTemplate = ComponentType<{
  title: string;
  sceneContent?: (heading: ReactNode) => ReactNode;
}>;

export interface StatePageProps extends Omit<ErrorLayoutProps, 'heading'> {
  Page: StatePageTemplate;
  /** The h1 and the document title. */
  title: string;
  /** Puts the focus on the h1 (useHeadingFocusWhen): for a state without a retry, which has its own focus rules. */
  focusHeading?: boolean | undefined;
}

/** A whole page in the state: the page template with the card in the place of its heading and content. */
export function StatePage({ Page, title, focusHeading = false, ...layout }: StatePageProps) {
  useHeadingFocusWhen(focusHeading, title);
  return <Page title={title} sceneContent={(heading) => <ErrorLayout heading={heading} {...layout} />} />;
}

/** The picture for a request that failed. */
export function failureKind(error: unknown): PageStateKind {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline';
  const status = (error as { status?: unknown } | null | undefined)?.status;
  if (status === 403) return 'forbidden';
  if (status === 429 || status === 503) return 'busy';
  return typeof status === 'number' && status >= 500 ? 'server' : 'failed';
}
