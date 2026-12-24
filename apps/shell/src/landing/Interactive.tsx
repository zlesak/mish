import { useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import type { NavigationType } from 'react-router';
import { useAuth } from '@mish/auth';
import actions from '../layout/actions.module.css';
import { paths } from '../paths';
import { remotes } from '../remotes';
import { CHAPTER_TERMS, LETTERS, QUIZ, STRUCTURES, type Question } from './anatomy';
import { COVERS_STAGE } from './arrangeLabels';
import { holdPlace } from './holdPlace';
import { stageSource } from './scan';
import { NEUTRAL_VIEWS, STAND_IN_LABELS, type StageLayout, type StageSource } from './stage';
import { StageView, type StageLabelSpec } from './StageView';
import { highlightFor, labelsFor, quizReducer, scanShot, standInShot, STORY_START, type QuizState } from './story';
import { useHydrated, useLow, useReducedMotion, useStepScroll, useWide } from './useStory';
import styles from './Interactive.module.css';
import './snap.css';

/** A model drawn sooner than this is not said to be loading, ms. */
const LOADING_NOTICE = 1000;
/** How long the choices wait for the live model before the names are offered instead, ms. */
const LOADING_LIMIT = 20_000;

const RIGHT_MARK = ' ✓';
const WRONG_MARK = ' ✕';

/** A marker of a placeholder's value in a translated text, to put an element there (the names are Latin). */
const MARK = '\u0001';
const marked = (value: string) => `${MARK}${value}${MARK}`;
const withElements = (text: string, element: (value: string) => ReactNode): ReactNode[] =>
  text.split(MARK).map((part, index) => (index % 2 ? element(part) : part));

/**
 * The interactive part of the landing page (#611): four steps over a sticky stage with the model (opening, chapter,
 * list of structures, quiz). The scroll position says which step is shown; CSS scroll snap stops on each.
 *
 * Choosing on the model needs the scan, a viewer that can draw it and a stage in sight. Without them (the stand-in,
 * no WebGL 2, less data, a failure, a low narrow window) the terms and the list are text and the quiz asks for the
 * Latin names: nothing invites a click on a bone. Until the model is drawn the choices are disabled.
 */
export function Interactive({
  heading,
  source = stageSource,
  navigation,
}: {
  heading: ReactNode;
  source?: StageSource;
  /** How the router reached the page (useStory.ts). */
  navigation?: `${NavigationType}`;
}) {
  const { t } = useTranslation('shell');
  const { user } = useAuth();
  const [chapterArea, setChapterArea] = useState(STORY_START.chapterArea);
  const [modelArea, setModelArea] = useState<string | null>(STORY_START.modelArea);
  const [paint, setPaint] = useState(STORY_START.paint);
  const [quiz, dispatch] = useReducer(quizReducer, STORY_START.quiz);
  const rootRef = useRef<HTMLDivElement>(null);
  const scene = useStepScroll(rootRef, navigation);
  const layout: StageLayout = useWide() ? 'wide' : 'narrow';
  // Side by side the text lies over the stage and labels keep off it; on a narrow screen it passes under the stage.
  const covers = layout === 'wide' ? { [COVERS_STAGE]: true } : {};
  const reduced = useReducedMotion();
  const [unavailable, setUnavailable] = useState(false);
  const [live, setLive] = useState(false);
  const low = useLow();
  // The choices are laid out as buttons from the start, so nothing moves when the model is drawn; until then they are
  // disabled: there is nothing to see yet, and before the script runs a button would do nothing. A model that takes too
  // long is not waited for: the choices become text and names until it comes.
  const [timedOut, setTimedOut] = useState(false);
  const [slow, setSlow] = useState(false);
  // Where the reader was before a change of the choices (holdPlace.ts).
  const placeRef = useRef<((changed: boolean) => void) | null>(null);
  // Left before the change was rendered: anchoring comes back all the same.
  useEffect(() => () => placeRef.current?.(false), []);
  useEffect(() => {
    if (!source.scan) return;
    const notice = window.setTimeout(() => setSlow(true), LOADING_NOTICE);
    const limit = window.setTimeout(() => {
      placeRef.current = holdPlace();
      setTimedOut(true);
    }, LOADING_LIMIT);
    return () => {
      window.clearTimeout(notice);
      window.clearTimeout(limit);
    };
  }, [source.scan]);
  const late = timedOut && !live;
  const onModel = source.scan && !unavailable && !low && !late;
  const ready = onModel && live;
  // A reader who has begun answering with names goes on with them when the model comes.
  const [byName, setByName] = useState(false);
  const quizOnModel = onModel && !byName;
  const shownRef = useRef(onModel);
  useLayoutEffect(() => {
    placeRef.current?.(shownRef.current !== onModel);
    shownRef.current = onModel;
    placeRef.current = null;
  });
  const state = { scene, chapterArea, modelArea, paint, quiz };
  // Said on the stage, seen and announced: the model is loading, or the quiz has gone on without it.
  const waits = source.scan && !unavailable && !low && !live;
  const status = !waits ? null : late ? t('landing.stage.late') : slow ? t('landing.stage.loading') : null;

  const modelDrawn = () => {
    placeRef.current = holdPlace();
    setLive(true);
    // A late model changes no choice under the focus: a quiz being answered with names stays with them.
    if (late && document.activeElement?.closest('[data-scene="quiz"] button')) setByName(true);
  };

  const answer = (option: number) => {
    if (late) setByName(true);
    dispatch({ type: 'answer', option });
  };
  /** A click on the model means what the step is about: a choice in the chapter and the list, an answer in the quiz. */
  const pick = (area: string | null) => {
    if (!area) return;
    if (scene === 'model') setModelArea(area);
    else if (scene === 'chapter' && CHAPTER_TERMS.some((terms) => Object.values<string>(terms).includes(area)))
      setChapterArea(area);
    else if (scene === 'quiz' && quizOnModel) {
      const option = QUIZ[quiz.index]?.options.indexOf(area) ?? -1;
      if (option >= 0) answer(option);
    }
  };

  const standInLabels = useMemo(
    (): StageLabelSpec[] =>
      STAND_IN_LABELS.map(({ id, point, normal, side }) => ({
        id,
        point,
        normal,
        side,
        occlude: true,
        text:
          id === 'outer' ? t('landing.stage.outer') : id === 'top' ? t('landing.stage.top') : t('landing.stage.inner'),
      })),
    [t],
  );
  const shot = source.scan ? scanShot(state, layout, source.views ?? NEUTRAL_VIEWS) : standInShot(state, layout);
  // Without letters to answer with, the question is about a name: the model shows none of its own.
  const labels: readonly StageLabelSpec[] = source.scan
    ? scene === 'quiz' && !quizOnModel
      ? []
      : labelsFor(state, layout)
    : scene === 'intro'
      ? standInLabels
      : [];
  const posterLabels = source.scan
    ? {
        wide: labelsFor(STORY_START, 'wide'),
        narrow: labelsFor(STORY_START, 'narrow'),
      }
    : { wide: standInLabels, narrow: standInLabels };

  const signedIn = !!user;
  const id = useId();
  const titles = { chapter: `${id}-chapter`, model: `${id}-model`, quiz: `${id}-quiz` };

  return (
    <div ref={rootRef} className={styles.story} data-story>
      <div className={styles.stageHolder}>
        <StageView
          source={source}
          shot={reduced ? { ...shot, sway: false } : shot}
          highlight={source.scan ? highlightFor(state) : null}
          paintAll={source.scan && scene === 'model' && paint}
          labels={labels}
          posterLabels={posterLabels}
          label={source.scan ? t('landing.stageLabel') : t('landing.stageLabelStandIn')}
          onPick={pick}
          onUnavailable={() => {
            placeRef.current = holdPlace();
            setUnavailable(true);
          }}
          onLive={modelDrawn}
          status={status}
        />
      </div>

      <div id="intro" data-scene="intro" className={`${styles.step} ${styles.intro}`}>
        <div className={styles.wrap}>
          <div className={styles.copy} {...covers}>
            {heading}
            <p className={styles.lead}>{t('landing.lead')}</p>
            <div className={actions.row}>
              <a
                className={`${actions.button} ${actions.accent} ${actions.pill}`}
                href={signedIn ? paths.dashboard : paths.signIn}
              >
                {signedIn ? t('landing.overview') : t('landing.start')}
              </a>
              <a
                className={`${actions.button} ${actions.pill} ${styles.outline}`}
                href={signedIn ? remotes.models.basePath : '#chapter'}
              >
                {signedIn ? t('landing.models') : t('landing.tryIt')}
              </a>
            </div>
          </div>
          <p className={styles.plate} {...covers}>
            {source.areas
              ? withElements(t('landing.plate', { name: marked('Femur'), count: source.areas.list.length }), (name) => (
                  <i key={name} lang="la">
                    {name}
                  </i>
                ))
              : t('landing.plateStandIn')}
          </p>
        </div>
      </div>

      <section id="chapter" data-scene="chapter" className={styles.step} aria-labelledby={titles.chapter}>
        <div className={styles.wrap}>
          <div className={styles.card} {...covers}>
            <h2 id={titles.chapter}>{onModel ? t('landing.chapter.title') : t('landing.chapter.titleStill')}</h2>
            <p className={actions.muted}>{onModel ? t('landing.chapter.intro') : t('landing.chapter.introStill')}</p>
            <div className={styles.reading}>
              {[
                t('landing.chapter.p1', {
                  head: marked(CHAPTER_TERMS[0].head),
                  neck: marked(CHAPTER_TERMS[0].neck),
                }),
                t('landing.chapter.p2', {
                  major: marked(CHAPTER_TERMS[1].major),
                  minor: marked(CHAPTER_TERMS[1].minor),
                  line: marked(CHAPTER_TERMS[1].line),
                  crest: marked(CHAPTER_TERMS[1].crest),
                }),
              ].map((text) => (
                <p key={text}>
                  {withElements(text, (area) =>
                    onModel ? (
                      <span
                        key={area}
                        className={styles.term}
                        lang="la"
                        role="button"
                        tabIndex={ready ? 0 : undefined}
                        aria-disabled={ready ? undefined : true}
                        aria-pressed={chapterArea === area}
                        onClick={() => ready && setChapterArea(area)}
                        onKeyDown={(event) => {
                          if (!ready || (event.key !== 'Enter' && event.key !== ' ')) return;
                          event.preventDefault();
                          setChapterArea(area);
                        }}
                      >
                        {area}
                      </span>
                    ) : (
                      <em key={area} className={styles.name} lang="la">
                        {area}
                      </em>
                    ),
                  )}
                </p>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section id="model" data-scene="model" className={styles.step} aria-labelledby={titles.model}>
        <div className={styles.wrap}>
          <div className={`${styles.card} ${styles.list}`} {...covers}>
            <h2 id={titles.model}>{t('landing.structures.title')}</h2>
            <p className={actions.muted}>
              {onModel ? t('landing.structures.intro') : t('landing.structures.introStill')}
            </p>
            {onModel && source.areas ? (
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={paint}
                  disabled={!ready}
                  onChange={(event) => setPaint(event.target.checked)}
                />
                {t('landing.structures.paint')}
              </label>
            ) : null}
            <ul className={styles.chips}>
              {(source.areas?.list.map((area) => area.key) ?? STRUCTURES).map((name) => {
                const color = source.areas?.list.find((area) => area.key === name)?.color;
                const content = (
                  <>
                    {color ? (
                      <svg className={styles.swatch} aria-hidden="true" focusable="false">
                        <rect width="100%" height="100%" fill={color} />
                      </svg>
                    ) : null}
                    {name}
                  </>
                );
                return (
                  <li key={name}>
                    {onModel ? (
                      <button
                        type="button"
                        className={styles.chip}
                        disabled={!ready}
                        lang="la"
                        aria-pressed={modelArea === name}
                        onClick={() => setModelArea(modelArea === name ? null : name)}
                      >
                        {content}
                      </button>
                    ) : (
                      <span className={styles.item} lang="la">
                        {content}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </section>

      <section id="quiz" data-scene="quiz" className={styles.step} aria-labelledby={titles.quiz}>
        <div className={styles.wrap}>
          <div className={styles.card} {...covers}>
            <h2 id={titles.quiz}>{t('landing.quiz.title')}</h2>
            <Quiz
              quiz={quiz}
              onModel={quizOnModel}
              ready={quizOnModel && live}
              onAnswer={answer}
              onNext={() => dispatch({ type: 'next' })}
              onRestart={() => {
                setByName(false);
                dispatch({ type: 'restart' });
              }}
            />
          </div>
        </div>
      </section>
    </div>
  );
}

function Quiz({
  quiz,
  onModel,
  ready,
  onAnswer,
  onNext,
  onRestart,
}: {
  quiz: QuizState;
  /** The options are letters on the model; otherwise they are the names themselves. */
  onModel: boolean;
  /** Whether the question can be answered: the letters are on the model, or the names are not waiting for the script. */
  ready: boolean;
  onAnswer: (option: number) => void;
  onNext: () => void;
  onRestart: () => void;
}) {
  const { t } = useTranslation('shell');
  const question = QUIZ[quiz.index];
  const names: Record<Question['why'], string> = {
    trochanterMinor: t('landing.quiz.names.trochanterMinor'),
    condylusMedialis: t('landing.quiz.names.condylusMedialis'),
    faciesPatellaris: t('landing.quiz.names.faciesPatellaris'),
  };
  const answered = quiz.answer !== null;
  const hydrated = useHydrated();
  const scoreId = useId();
  // After the visitor's own action the keyboard goes to what comes next (the pressed button is disabled or gone).
  const nextRef = useRef<HTMLButtonElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);
  const touchedRef = useRef(false);
  useEffect(() => {
    if (!touchedRef.current) {
      touchedRef.current = quiz.answer !== null || quiz.index > 0;
      if (!touchedRef.current) return;
    }
    const next = nextRef.current ?? firstRef.current;
    next?.focus({ preventScroll: true });
    // Not out of the window on a small phone; no further than needed (scroll-padding keeps it off the header and stage).
    next?.scrollIntoView?.({ block: 'nearest' });
  }, [quiz.answer, quiz.index]);

  if (!question) {
    return (
      <div className={styles.quiz}>
        <p id={scoreId} className={styles.score}>
          {t('landing.quiz.score', { score: quiz.score, total: QUIZ.length })}
        </p>
        <p role="status">{quiz.score === QUIZ.length ? t('landing.quiz.perfect') : t('landing.quiz.retryHint')}</p>
        <div className={actions.row}>
          <button
            ref={nextRef}
            type="button"
            className={`${actions.button} ${actions.primary}`}
            aria-describedby={scoreId}
            onClick={onRestart}
          >
            {t('landing.quiz.again')}
          </button>
        </div>
      </div>
    );
  }
  const chosen = quiz.answer === null ? undefined : question.options[quiz.answer];
  return (
    <div className={styles.quiz}>
      <p className={actions.muted}>
        {onModel
          ? t('landing.quiz.progress', { current: quiz.index + 1, total: QUIZ.length })
          : t('landing.quiz.progressNoModel', { current: quiz.index + 1, total: QUIZ.length })}
      </p>
      <p className={styles.question}>
        {onModel
          ? withElements(t('landing.quiz.where', { name: marked(question.ask) }), (name) => (
              <i key={name} lang="la">
                {name}
              </i>
            ))
          : t('landing.quiz.latinFor', { name: names[question.why] })}
      </p>
      <div className={onModel ? styles.options : styles.names} role="group" aria-label={t('landing.quiz.options')}>
        {question.options.map((option, index) => {
          const letter = LETTERS[index]!;
          const shown = onModel ? letter : option;
          const right = answered && option === question.ask;
          const wrong = answered && index === quiz.answer && !right;
          return (
            <button
              key={option}
              ref={index === 0 ? firstRef : undefined}
              type="button"
              disabled={answered || (onModel ? !ready : !hydrated)}
              className={`${styles.option} ${right ? styles.right : wrong ? styles.wrong : ''}`}
              aria-label={
                right
                  ? t('landing.quiz.optionCorrect', { option: shown })
                  : wrong
                    ? t('landing.quiz.optionWrong', { option: shown })
                    : shown
              }
              onClick={() => onAnswer(index)}
            >
              <span lang={onModel ? undefined : 'la'}>{shown}</span>
              {right ? RIGHT_MARK : wrong ? WRONG_MARK : null}
            </button>
          );
        })}
      </div>
      <div role="status">
        {chosen === undefined ? null : (
          <p className={chosen === question.ask ? styles.message : `${styles.message} ${styles.bad}`}>
            <strong>
              {chosen === question.ask
                ? t('landing.quiz.correct')
                : onModel
                  ? t('landing.quiz.wrong', { name: chosen })
                  : t('landing.quiz.notRight')}
            </strong>
            {question.why === 'trochanterMinor'
              ? t('landing.quiz.why.trochanterMinor')
              : question.why === 'condylusMedialis'
                ? t('landing.quiz.why.condylusMedialis')
                : t('landing.quiz.why.faciesPatellaris')}
          </p>
        )}
      </div>
      {answered ? (
        <div className={actions.row}>
          <button ref={nextRef} type="button" className={`${actions.button} ${actions.primary}`} onClick={onNext}>
            {quiz.index + 1 < QUIZ.length ? t('landing.quiz.next') : t('landing.quiz.finish')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
