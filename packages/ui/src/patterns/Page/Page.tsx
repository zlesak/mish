import { useEffect, type ReactNode } from 'react';
import { MAIN_CONTENT_ID, PAGE_TITLE_ID } from './ids';
import { useDocumentTitle } from './useDocumentTitle';
import a11y from '../../internal/a11y.module.css';
import styles from './Page.module.css';

export interface PageProps {
  /** Page title: the one `h1` and the start of the document title. Must not be empty. */
  title: string;
  /** Application name appended to the document title, e.g. "MISH". */
  siteName: string;
  /** `<AppHeader>`: skip link, header and main navigation. */
  header: ReactNode;
  /** `<AppFooter>` with the mandatory links (#39). */
  footer: ReactNode;
  /** Optional content next to the h1 (page actions). */
  headerActions?: ReactNode;
  /**
   * A notice that opens the page, before the h1 (the overview's offer of the guided tour, #474): the top of the screen
   * is the part the fixed cookie bar never covers on a phone. In the first render, so it moves nothing after the paint.
   */
  notice?: ReactNode;
  /**
   * A screen with a scene (#659): the content runs from edge to edge, the h1 and the notice keep the page's side
   * spacing, and the header stays at the top from 64rem (AppHeader.module.css). Content gives its text its own spacing.
   */
  scene?: boolean;
  /** The h1 (and its actions) centred, for a landing page whose content is centred too. */
  centered?: boolean;
  /** The h1 is read, not shown: a page whose content is still on its way (#667). */
  titleHidden?: boolean;
  /** Content; headings inside start at h2. */
  children?: ReactNode;
  /**
   * A screen with a scene whose content places the template's `h1` itself (the landing page, #611: the h1 stands over
   * the scene). It is rendered instead of the template's heading row and `headerActions`; implies `scene`.
   */
  sceneContent?: (heading: ReactNode) => ReactNode;
}

/**
 * Page template (#19, #39): landmarks header / nav / main / footer, skip link target, exactly one non-empty `h1`
 * (the title) and a unique document title. Content must not render its own `h1`; in development the template
 * reports a second one in the console.
 */
export function Page({
  title,
  siteName,
  header,
  footer,
  headerActions,
  notice,
  centered = false,
  scene = false,
  titleHidden = false,
  children,
  sceneContent,
}: PageProps) {
  if (!title.trim()) throw new Error('Page: title must not be empty (one non-empty h1, #39)');
  const mainRef = useDocumentTitle(title, siteName);

  useEffect(() => {
    // Not in a production build, which does not even count.
    if (process.env.NODE_ENV === 'production') return;
    const count = document.querySelectorAll('h1').length;
    if (count !== 1) {
      console.error(`Page "${title}": expected exactly one h1, found ${count} (#39)`);
    }
  });

  const h1 = (
    // #443: focusable from script (not by Tab), so a successful retry of the whole page can put the keyboard here.
    <h1 id={PAGE_TITLE_ID} tabIndex={-1} className={titleHidden ? a11y.visuallyHidden : styles.title}>
      {title}
    </h1>
  );
  const fullWidth = scene || !!sceneContent;
  return (
    <div className={styles.page} data-page={fullWidth ? 'scene' : undefined}>
      {header}
      <main
        ref={mainRef}
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
        className={fullWidth ? `${styles.main} ${styles.scene}` : styles.main}
      >
        {sceneContent ? (
          <>
            {notice ? (
              <div className={styles.sceneNotice} data-scene-notice="">
                {notice}
              </div>
            ) : null}
            {sceneContent(h1)}
          </>
        ) : (
          <>
            {notice}
            <div className={centered ? `${styles.heading} ${styles.centered}` : styles.heading}>
              {h1}
              {headerActions ? <div className={styles.actions}>{headerActions}</div> : null}
            </div>
          </>
        )}
        {children}
      </main>
      {footer}
    </div>
  );
}
