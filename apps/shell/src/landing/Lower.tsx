import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from '@mish/i18n';
import { useAuth } from '@mish/auth';
import { FacultyLogos } from '@mish/ui/landing-art';
import actions from '../layout/actions.module.css';
import { paths } from '../paths';
import { useHydrated } from './useStory';
import styles from './Lower.module.css';

/** The guides' screenshots, copied into the release by the build (rsbuild.config.ts). */
const shot = (name: string) => `/landing/guides/${name}.webp`;
const NEXT_KEYS: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

function Teach() {
  const { t } = useTranslation('shell');
  const [selected, setSelected] = useState(0);
  const hydrated = useHydrated();
  const tabsRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const titleId = `${id}-title`;
  const panelId = `${id}-panel`;
  const tools = [
    {
      image: shot('chapter-edit-editor'),
      title: t('landing.teach.chapterTitle'),
      text: t('landing.teach.chapterText'),
      alt: t('landing.teach.chapterAlt'),
    },
    {
      image: shot('quiz-edit-texture'),
      title: t('landing.teach.quizTitle'),
      text: t('landing.teach.quizText'),
      alt: t('landing.teach.quizAlt'),
    },
    {
      image: shot('quiz-results-overview'),
      title: t('landing.teach.resultsTitle'),
      text: t('landing.teach.resultsText'),
      alt: t('landing.teach.resultsAlt'),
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
          <h2 id={titleId}>{t('landing.teach.title')}</h2>
          <p className={styles.lead}>{t('landing.teach.lead')}</p>
          <div ref={tabsRef} className={styles.tabs} role="tablist" aria-label={t('landing.teach.tabs')}>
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
            <figcaption>{t('landing.teach.caption')}</figcaption>
          </figure>
        </div>
      </div>
    </section>
  );
}

/** What follows the interactive part (#611): features, the part for teachers, both faculties and the closing call. */
export function Lower() {
  const { t } = useTranslation('shell');
  const { user } = useAuth();
  const id = useId();
  const features = [
    [t('landing.features.browserTitle'), t('landing.features.browserText')],
    [t('landing.features.keyboardTitle'), t('landing.features.keyboardText')],
    [t('landing.features.languageTitle'), t('landing.features.languageText')],
    [t('landing.features.themeTitle'), t('landing.features.themeText')],
  ] as const;
  const faculties = [
    {
      id: 'lfhk',
      name: t('landing.facultyLfhkAlt'),
      href: 'https://www.lfhk.cuni.cz/',
      text: t('landing.coop.lfhk'),
    },
    {
      id: 'fim-uhk',
      name: t('landing.facultyFimAlt'),
      href: 'https://www.uhk.cz/cs/fakulta-informatiky-a-managementu',
      text: t('landing.coop.fim'),
    },
  ] as const;
  return (
    <div className={styles.rest}>
      <section className={styles.facts} aria-label={t('landing.features.label')}>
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
          <h2 id={`${id}-coop`}>{t('landing.coop.title')}</h2>
          <div className={styles.faculties}>
            {faculties.map(({ text, ...faculty }) => (
              <div key={faculty.id} className={styles.faculty}>
                <FacultyLogos newWindow={t('landing.newWindow')} faculties={[faculty]} />
                <p>{text}</p>
              </div>
            ))}
          </div>
          <p>
            <a href={paths.info}>{t('landing.info')}</a>
          </p>
        </div>
      </section>

      <section className={`${styles.band} ${styles.end}`} aria-labelledby={`${id}-end`}>
        <div className={`${styles.wrap} ${styles.stack}`}>
          <h2 id={`${id}-end`}>{t('landing.end.title')}</h2>
          {user ? null : <p className={styles.lead}>{t('landing.end.lead')}</p>}
          <a
            className={`${actions.button} ${actions.accent} ${actions.pill}`}
            href={user ? paths.dashboard : paths.signIn}
          >
            {user ? t('landing.overview') : t('landing.start')}
          </a>
        </div>
      </section>
    </div>
  );
}
