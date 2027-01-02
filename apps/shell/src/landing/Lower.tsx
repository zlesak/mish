import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from '@mish/i18n';
import { useAuth } from '@mish/auth';
import { FacultyLogos } from '@mish/ui/landing-art';
import actions from '../layout/actions.module.css';
import { infoHref, paths } from '../paths';
import { remotes } from '../remotes';
import { useHydrated } from './useStory';
import styles from './Lower.module.css';

/** The guides' screenshots, copied into the release by the build (rsbuild.config.ts). */
const shot = (name: string) => `/landing/guides/${name}.webp`;
/** The sample's page, of the chapters remote. */
const SAMPLE_PATH = `${remotes.chapters.basePath}/sample`;
const NEXT_KEYS: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

function Teach() {
  const { t } = useTranslation('landing');
  const [selected, setSelected] = useState(0);
  const hydrated = useHydrated();
  const tabsRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const titleId = `${id}-title`;
  const panelId = `${id}-panel`;
  const tools = [
    {
      image: shot('chapter-edit-editor'),
      title: t('teach.chapterTitle'),
      text: t('teach.chapterText'),
      alt: t('teach.chapterAlt'),
    },
    {
      image: shot('quiz-edit-texture'),
      title: t('teach.quizTitle'),
      text: t('teach.quizText'),
      alt: t('teach.quizAlt'),
    },
    {
      image: shot('quiz-results-overview'),
      title: t('teach.resultsTitle'),
      text: t('teach.resultsText'),
      alt: t('teach.resultsAlt'),
    },
  ];
  const tool = tools[selected]!;
  const move = (event: KeyboardEvent) => {
    const step = NEXT_KEYS[event.key];
    const to =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tools.length - 1
          : step
            ? (selected + step + tools.length) % tools.length
            : null;
    if (to === null) return;
    event.preventDefault();
    setSelected(to);
    tabsRef.current?.querySelectorAll('button')[to]?.focus();
  };
  return (
    <section className={styles.band} aria-labelledby={titleId}>
      <div className={`${styles.wrap} ${styles.teach}`}>
        <div className={styles.teachText}>
          <h2 id={titleId}>{t('teach.title')}</h2>
          <p className={styles.lead}>{t('teach.lead')}</p>
          <div ref={tabsRef} className={styles.tabs} role="tablist" aria-label={t('teach.tabs')}>
            {tools.map((item, index) => (
              <button
                key={item.image}
                type="button"
                disabled={!hydrated}
                role="tab"
                id={`${id}-tab${index}`}
                aria-controls={panelId}
                aria-selected={index === selected}
                tabIndex={index === selected ? 0 : -1}
                onClick={() => setSelected(index)}
                onKeyDown={move}
              >
                <strong>{item.title}</strong>
                {item.text}
              </button>
            ))}
          </div>
        </div>
        <div role="tabpanel" id={panelId} aria-labelledby={`${id}-tab${selected}`} tabIndex={0}>
          <figure className={styles.figure}>
            <div className={styles.frame}>
              <img
                className={selected === 1 ? styles.lower : undefined}
                src={tool.image}
                alt={tool.alt}
                loading="lazy"
                decoding="async"
              />
            </div>
            <figcaption>{t('teach.caption')}</figcaption>
          </figure>
        </div>
      </div>
    </section>
  );
}

/** For whom MISH is and what to do without an account; the sign-in notices of the other pages lead here. */
function ForWhom() {
  const { t } = useTranslation('landing');
  const [before, after] = t('forWhom.without', { contact: '\u0001' }).split('\u0001');
  return (
    <div id="for-whom" data-anchor className={styles.forWhom}>
      <h3>{t('forWhom.title')}</h3>
      <p>{t('forWhom.who')}</p>
      <p>
        {before}
        <a href={infoHref('contact')}>{t('forWhom.contact')}</a>
        {after}
      </p>
      <p>{t('forWhom.teachers')}</p>
    </div>
  );
}

/** Whether there is a public sample chapter (CH-078). A plain request: the landing page loads no API client. */
function useSample() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/public-sample/status', { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<{ available?: boolean }>) : null))
      .then((body) => setAvailable(body?.available === true))
      // eslint-disable-next-line mish/no-dropped-rejection -- no answer, no link: the page needs nothing else from this
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return available;
}

/** What follows the interactive part (#611): features, the part for teachers, both faculties and the closing call. */
export function Lower() {
  const { t } = useTranslation('landing');
  const { user } = useAuth();
  const sample = useSample();
  const id = useId();
  const features = [
    [t('features.browserTitle'), t('features.browserText')],
    [t('features.keyboardTitle'), t('features.keyboardText')],
    [t('features.languageTitle'), t('features.languageText')],
    [t('features.themeTitle'), t('features.themeText')],
  ] as const;
  const faculties = [
    {
      id: 'lfhk',
      name: t('facultyLfhkAlt'),
      href: 'https://www.lfhk.cuni.cz/',
      text: t('coop.lfhk'),
    },
    {
      id: 'fim-uhk',
      name: t('facultyFimAlt'),
      href: 'https://www.uhk.cz/cs/fakulta-informatiky-a-managementu',
      text: t('coop.fim'),
    },
  ] as const;
  return (
    <div className={styles.rest}>
      <section className={styles.facts} aria-label={t('features.label')}>
        <ul className={styles.wrap}>
          {features.map(([title, text]) => (
            <li key={title}>
              <strong>{title}</strong>
              {text}
            </li>
          ))}
        </ul>
      </section>

      <Teach />

      <section className={`${styles.band} ${styles.coop}`} aria-labelledby={`${id}-coop`}>
        <div className={`${styles.wrap} ${styles.stack}`}>
          <h2 id={`${id}-coop`}>{t('coop.title')}</h2>
          <div className={styles.faculties}>
            {faculties.map(({ text, ...faculty }) => (
              <div key={faculty.id} className={styles.faculty}>
                <FacultyLogos newWindow={t('newWindow')} faculties={[faculty]} />
                <p>{text}</p>
              </div>
            ))}
          </div>
          <p>
            <a href={paths.info}>{t('info')}</a>
          </p>
        </div>
      </section>

      <section className={`${styles.band} ${styles.end}`} aria-labelledby={`${id}-end`}>
        <div className={`${styles.wrap} ${styles.stack}`}>
          <h2 id={`${id}-end`}>{t('end.title')}</h2>
          {user ? null : <p className={styles.lead}>{t('end.lead')}</p>}
          <a
            className={`${actions.button} ${actions.accent} ${actions.pill}`}
            href={user ? paths.dashboard : paths.signIn}
          >
            {user ? t('overview') : t('start')}
          </a>
          {sample ? (
            <p className={styles.sample}>
              {t('sample.text')} <a href={SAMPLE_PATH}>{t('sample.link')}</a>
            </p>
          ) : null}
          {user ? null : <ForWhom />}
        </div>
      </section>
    </div>
  );
}
