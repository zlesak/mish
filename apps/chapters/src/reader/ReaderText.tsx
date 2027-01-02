// The text column of a chapter as a student reads it: the progress through the subchapters, "Obsah kapitoly" with its
// search, the subchapter's text and "Předchozí / Další". The reader's and the student preview's (the same DOM); what
// differs is handed in: the preview keeps the subchapter to itself and knows of nothing read.
import { Fragment, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router';
import type { AreaRef } from '@mish/content';
import { ContentView, type ContentViewProps } from '@mish/content/react';
import { useTranslation } from '@mish/i18n';
import type { ViewerArea } from '@mish/3d-viewer';
import { Button } from '@mish/ui/button';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { renderChapterImage, renderImageCredit } from '../common/ChapterImageById';
import { searchQuery } from './search';
import { subchapterCount, subchapterNumber, type ReadingStep } from './steps';
import { STEP_CONTENT_ATTR, useChapterSearch } from './useChapterSearch';
import { useFloatingNav, useWideLayout } from './useFloatingNav';
import { STEP_END_ATTR } from './useReadingProgress';
import styles from './Reader.module.css';

/** Id of the subchapter text: the focus target after moving to the introduction (URL fragment). */
export const TEXT_ID = 'chapter-text';

/**
 * #249: where the keyboard and screen reader land after moving to a step: its heading (ContentView's `content-` ids),
 * the text for the introduction (it has no heading of its own). The shell scrolls to it only when it is off screen.
 */
export const stepTarget = (step: ReadingStep): string => (step.id ? `content-${step.id}` : TEXT_ID);

// The search field of "Obsah kapitoly" (React Aria text field) loads when the panel first opens.
const TextField = lazyRetry(() => import('@mish/ui/text-field').then((m) => ({ default: m.TextField })));
export interface ReaderTextProps {
  steps: readonly ReadingStep[];
  current: number;
  /** Shows step `index`, and moves to the element `target` names (`stepTarget`, a section's heading). */
  goTo: (index: number, options?: { target?: string }) => void;
  /** Shows the step of an occurrence of the search; the keyboard stays. */
  reveal: (index: number) => void;
  /** The areas of the model on screen: the text is drawn again with them. */
  areas: readonly ViewerArea[];
  articleRef: RefObject<HTMLDivElement | null>;
  /** The arrival named no place: the word of `?q=` is searched and gone to (#1058). */
  searchFromAddress?: boolean;
  /** What stands for the model when there is one column (ReaderColumns). */
  inline: ReactNode;
  /** Said under the subchapter's text, above "Předchozí / Další". */
  after?: ReactNode;
  /** The address of a step, where it has one. */
  stepHref?: (index: number) => string;
  /** How a stored picture is drawn; without it with the signed-in reader's token. */
  renderImage?: ContentViewProps['renderImage'];
  renderImageCredit?: ContentViewProps['renderImageCredit'];
  /** What this reader has read; none for who only looks at the chapter. */
  progress?: { read: ReadonlySet<string>; readCount: number; total: number };
  content: {
    onNavigate: (href: string) => void;
    areaColor: (area: AreaRef) => string | null;
    onAreaSelect: (area: AreaRef, term?: Element) => void;
    areaSelected: (area: AreaRef) => boolean;
  };
}

export function ReaderText(props: ReaderTextProps) {
  const { steps, current, goTo, reveal, areas, articleRef, inline, after, stepHref, progress, content } = props;
  const { t } = useTranslation('chapters');
  const tocId = useId();
  const step = steps[current]!;
  const progressRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  // #249: "Předchozí / Další" stays at the bottom of the screen once the progress bar is scrolled away.
  const wide = useWideLayout();
  const stepKey = `${step.id ?? 'intro'}:${step.modelId ?? ''}`;
  const floating = useFloatingNav(progressRef, stepKey, wide, navRef);
  const tocButtonRef = useRef<HTMLDivElement>(null);
  const tocPanelRef = useRef<HTMLDivElement>(null);
  const [tocOpen, setTocOpen] = useState(false);
  // The text re-renders with the step and the areas (area links): the search takes its ranges from it again.
  const found = useChapterSearch(articleRef, current, reveal, areas, props.searchFromAddress);
  const search = found.query;

  const number = subchapterNumber(steps, current);
  const subchapters = subchapterCount(steps);

  const query = searchQuery(search);
  const total = found.occurrences.length;
  const matchedSteps = found.perStep.size;
  const listed = steps
    .map((s, index) => ({ s, index }))
    .filter(({ s, index }) => !query || found.perStep.has(index) || searchQuery(s.title).includes(query));

  const closeToc = () => {
    setTocOpen(false);
    tocButtonRef.current?.querySelector('button')?.focus({ preventScroll: true });
  };
  // The panel lies over the page: it closes as soon as the keyboard is anywhere else, so what has the focus is never
  // under it, and Escape closes it wherever the focus is.
  useEffect(() => {
    const panel = tocPanelRef.current;
    if (!tocOpen || !panel) return undefined;
    panel.focus({ preventScroll: true });
    // WebKit focuses the target of the URL's fragment again when a lazy chunk has loaded (the search field's, at the
    // first opening). The keyboard cannot get there by itself (not a tab stop, under the panel): it goes back.
    const leave = (event: FocusEvent) => {
      const { target } = event;
      if (!(target instanceof Element) || panel.contains(target)) return;
      if (target.id && window.location.hash === `#${target.id}`) panel.focus({ preventScroll: true });
      else setTocOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Taken: nothing around the panel (the student preview) leaves on the same press.
      event.preventDefault();
      setTocOpen(false);
      tocButtonRef.current?.querySelector('button')?.focus({ preventScroll: true });
    };
    document.addEventListener('focusin', leave);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('focusin', leave);
      document.removeEventListener('keydown', escape);
    };
  }, [tocOpen]);
  // Moving to an occurrence closes the panel, which lies over the text; the bar below the text goes on from there.
  const toSearchBarRef = useRef(false);
  const goToOccurrence = (move: () => void) => {
    move();
    toSearchBarRef.current = true;
    setTocOpen(false);
  };
  const searching = !tocOpen && found.active !== null && total > 0;
  useEffect(() => {
    if (!toSearchBarRef.current || !searching) return;
    toSearchBarRef.current = false;
    navRef.current?.querySelector<HTMLButtonElement>('[data-search-next] button')?.focus({ preventScroll: true });
  }, [searching]);
  const foundIn = found.active === null ? null : subchapterNumber(steps, found.occurrences[found.active]?.step ?? 0);
  const searchAt =
    found.active === null
      ? ''
      : foundIn === null
        ? t('reader.search.atIntro', { index: found.active + 1, count: total })
        : t('reader.search.at', { index: found.active + 1, count: total, step: foundIn });
  const endSearch = () => {
    found.setQuery('');
    articleRef.current?.focus({ preventScroll: true });
  };

  const stepLabel = (s: ReadingStep, index: number) => {
    if (s.id === null) return s.title;
    const values = { number: subchapterNumber(steps, index)!, title: s.title };
    return progress?.read.has(s.id) ? t('reader.progress.stepRead', values) : t('reader.progress.step', values);
  };

  /** "Předchozí" or "Další podkapitola": a link where the subchapter has an address. */
  const step_ = (side: 'prev' | 'next', index: number) => {
    const words = (
      <>
        <small>
          <span className={styles.navLong}>{side === 'prev' ? t('reader.nav.previous') : t('reader.nav.next')}</span>
          <span className={styles.navShort} aria-hidden="true">
            {side === 'prev' ? t('reader.nav.previousShort') : t('reader.nav.nextShort')}
          </span>
        </small>
        <b>{steps[index]!.title}</b>
      </>
    );
    return stepHref ? (
      <Link className={styles[side]} data-nav={side} to={stepHref(index)}>
        {words}
      </Link>
    ) : (
      <button
        type="button"
        className={styles[side]}
        data-nav={side}
        onClick={() => goTo(index, { target: stepTarget(steps[index]!) })}
      >
        {words}
      </button>
    );
  };

  const nextPrev = (
    <nav
      ref={navRef}
      className={styles.nextPrev}
      data-floating={floating || searching ? '' : undefined}
      data-searching={searching ? '' : undefined}
      aria-label={t('reader.nav.label')}
    >
      {/* Always there, so that what it says is heard. */}
      <p role="status" className={styles.searchAt}>
        {searching ? searchAt : ''}
      </p>
      {searching ? (
        <div className={styles.searchButtons}>
          <Button variant="quiet" onPress={found.previous}>
            {t('reader.search.previous')}
          </Button>
          <span data-search-next="">
            <Button variant="quiet" onPress={found.next}>
              {t('reader.search.next')}
            </Button>
          </span>
          <Button variant="quiet" onPress={endSearch}>
            {t('reader.search.end')}
          </Button>
        </div>
      ) : (
        <>
          {current > 0 ? step_('prev', current - 1) : <span />}
          {current < steps.length - 1 ? step_('next', current + 1) : null}
        </>
      )}
    </nav>
  );

  return (
    <>
      <div ref={progressRef} className={styles.progressBar}>
        {steps.length > 1 ? (
          <nav
            className={styles.progress}
            aria-label={
              number === null
                ? t('reader.progress.labelIntro')
                : t('reader.progress.label', { current: number, total: subchapters })
            }
          >
            <ol className={styles.segments}>
              {steps.map((s, index) => (
                <li key={s.id ?? 'intro'}>
                  <button
                    type="button"
                    className={styles.segment}
                    aria-current={index === current ? 'step' : undefined}
                    data-read={s.id !== null && progress?.read.has(s.id) ? '' : undefined}
                    aria-label={stepLabel(s, index)}
                    title={stepLabel(s, index)}
                    // #249: the page stays where it is (the heading under the bar is on screen); focus goes to it.
                    onClick={() => goTo(index, { target: stepTarget(s) })}
                  />
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        <div ref={tocButtonRef}>
          <Button
            variant="secondary"
            className={styles.tocToggle}
            aria-expanded={tocOpen}
            aria-controls={tocId}
            onPress={() => setTocOpen((open) => !open)}
          >
            {t('reader.toc.open')}
          </Button>
        </div>
        <p className={styles.position}>
          <span className={styles.current}>{step.title}</span>
          {number === null ? null : (
            <span>{t('reader.progress.position', { current: number, total: subchapters })}</span>
          )}
          {progress && progress.total > 0 ? (
            <span>{t('reader.progress.count', { read: progress.readCount, total: progress.total })}</span>
          ) : null}
        </p>

        {/* A panel over the text column (the whole screen on a phone); it closes when the keyboard leaves it. */}
        <div
          id={tocId}
          ref={tocPanelRef}
          className={styles.toc}
          hidden={!tocOpen}
          role="region"
          aria-labelledby={`${tocId}-title`}
          tabIndex={-1}
        >
          <div className={styles.tocMain}>
            <div className={styles.tocHead}>
              <h2 id={`${tocId}-title`} className={styles.modelTitle}>
                {t('reader.toc.list')}
              </h2>
              <Button variant="quiet" onPress={() => closeToc()}>
                {t('reader.toc.close')}
              </Button>
            </div>
            <div
              onKeyDown={(event) => {
                // Only the search field's Enter: what stands for a field that did not load has buttons of its own.
                if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
                  event.preventDefault();
                  if (total > 0) goToOccurrence(event.shiftKey ? found.previous : found.next);
                }
              }}
            >
              {/* Loaded on the first opening of the panel: the closed panel costs the reader nothing (budget). */}
              {tocOpen ? (
                <LazySection name={t('reader.search.label')} fallback={<div className={styles.fieldSlot} />}>
                  <TextField
                    type="search"
                    label={t('reader.search.label')}
                    placeholder={t('reader.search.placeholder')}
                    value={search}
                    onChange={found.setQuery}
                  />
                </LazySection>
              ) : null}
            </div>
            <div className={styles.searchStatus}>
              <p role="status">
                {!tocOpen || !query
                  ? ''
                  : total === 0
                    ? t('reader.search.none', { query: search.trim() })
                    : found.active === null
                      ? t('reader.search.count', { query: search.trim(), count: total, steps: matchedSteps })
                      : searchAt}
              </p>
              {total > 0 ? (
                <div className={styles.searchButtons}>
                  <Button variant="quiet" onPress={() => goToOccurrence(found.previous)}>
                    {t('reader.search.previous')}
                  </Button>
                  <Button variant="quiet" onPress={() => goToOccurrence(found.next)}>
                    {t('reader.search.next')}
                  </Button>
                </div>
              ) : null}
            </div>
            <ol className={styles.tocList} aria-label={t('reader.toc.list')}>
              {listed.map(({ s, index }) => {
                const hits = found.perStep.get(index) ?? 0;
                return (
                  <li key={s.id ?? 'intro'}>
                    <button
                      type="button"
                      className={styles.tocItem}
                      aria-current={index === current ? 'step' : undefined}
                      onClick={() => {
                        setTocOpen(false);
                        goTo(index, { target: stepTarget(s) });
                      }}
                    >
                      <span className={styles.tocNumber}>{subchapterNumber(steps, index)}</span>
                      <span className={styles.tocTitle}>{s.title}</span>
                      {hits > 0 ? <span className={styles.hits}>{t('reader.toc.hits', { count: hits })}</span> : null}
                    </button>
                    {s.sections.length > 0 ? (
                      <ul className={styles.sections}>
                        {s.sections.map((section) => (
                          <li key={section.id}>
                            <a
                              className={styles.section}
                              href={`#content-${section.id}`}
                              onClick={(event) => {
                                event.preventDefault();
                                setTocOpen(false);
                                goTo(index, { target: `content-${section.id}` });
                              }}
                            >
                              {section.title}
                            </a>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ol>
            {query && listed.length === 0 ? <p className={styles.muted}>{t('reader.toc.noMatch')}</p> : null}
          </div>
        </div>
      </div>

      {inline}

      {/* Every step is rendered (search counts in all of them), only the current one is shown. */}
      <div
        id={TEXT_ID}
        ref={articleRef}
        className={styles.article}
        tabIndex={-1}
        aria-label={t('reader.text', { title: step.title })}
        role="region"
      >
        {steps.map((s, index) => (
          <Fragment key={s.id ?? 'intro'}>
            <section hidden={index !== current} {...{ [STEP_CONTENT_ATTR]: index }}>
              <ContentView
                content={{ blocks: s.blocks }}
                renderImage={props.renderImage ?? renderChapterImage}
                renderImageCredit={props.renderImageCredit ?? renderImageCredit}
                {...content}
              />
            </section>
            {/* The end of the subchapter: seen = read (CH-030). Next to the step's section, not in it, so the
                student preview (same section DOM as the reader) and the search never meet it. */}
            <div
              aria-hidden="true"
              hidden={index !== current}
              className={styles.stepEnd}
              {...{ [STEP_END_ATTR]: index }}
            />
          </Fragment>
        ))}
      </div>

      {after}

      {nextPrev}
    </>
  );
}
