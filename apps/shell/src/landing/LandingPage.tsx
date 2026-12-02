import { useId } from 'react';
import { formatNumber, useTranslation } from '@mish/i18n';
import { useAuth } from '@mish/auth';
import { RETURN_PARAM } from '../auth/config';
import actions from '../layout/actions.module.css';
import { ShellPage } from '../layout/ShellPage';
import { paths } from '../paths';
import { remotes } from '../remotes';
import styles from './LandingPage.module.css';
import { useSummary } from './useSummary';
import { showcaseVideos } from './videos';

/** Sign-in that comes back to `returnTo` (SignInPage: `?navrat=`, only a path of this origin). */
const signInTo = (returnTo: string) => `${paths.signIn}?${new URLSearchParams({ [RETURN_PARAM]: returnTo })}`;

/** The decorative composition of the hero (design "Úvod"): a dark panel with a grid of plus signs, a light and a red area. */
const PLUS_COUNT = 20;
function HeroArt() {
  return (
    <div className={styles.art} aria-hidden="true">
      <div className={styles.artPanel} />
      <div className={styles.artLight} />
      <div className={styles.artRed} />
      <div className={styles.artGrid}>
        {Array.from({ length: PLUS_COUNT }, (_, index) => (
          <span key={index}>+</span>
        ))}
      </div>
    </div>
  );
}

/**
 * Public landing page (#116, #254; design "Úvod"): what MISH is, where to start, how one studies with it, the
 * cooperation of the two faculties with the counts of published content (NAV-008) and a link to the information page
 * (#39). Pre-rendered at build (VO-06, landing/prerender.tsx) so the first paint needs no JS; the prerendered buttons are
 * the visitor's (sign-in), a signed-in user gets the overview and the models directly. The counts need the API: the
 * block keeps its space while they load and disappears when they cannot be read. A showcase video appears only when its
 * files are in the release (videos.ts; none yet).
 */
export function LandingPage() {
  const { t, i18n } = useTranslation('shell');
  const { user } = useAuth();
  const summary = useSummary();
  const howId = useId();
  const coopId = useId();
  const steps = [
    { label: t('landing.step1Label'), title: t('landing.step1Title'), text: t('landing.step1Text') },
    { label: t('landing.step2Label'), title: t('landing.step2Title'), text: t('landing.step2Text') },
    { label: t('landing.step3Label'), title: t('landing.step3Title'), text: t('landing.step3Text') },
  ];
  const counts =
    summary.status === 'ready'
      ? [
          { label: t('landing.countModels'), value: summary.summary.models },
          { label: t('landing.countChapters'), value: summary.summary.chapters },
          { label: t('landing.countQuizzes'), value: summary.summary.quizzes },
        ]
      : [];
  return (
    <ShellPage title={t('home.title')}>
      {/* A direct child of the page's main with order -1: above the h1 that the page template renders (design). */}
      <p className={styles.overline}>{t('landing.overline')}</p>
      <div className={styles.hero}>
        <div className={styles.heroText}>
          <p className={styles.lead}>{t('landing.lead')}</p>
          <div className={actions.row}>
            <a
              className={`${actions.button} ${actions.accent} ${actions.pill}`}
              href={user ? paths.dashboard : paths.signIn}
            >
              {t('landing.start')}
            </a>
            <a
              className={`${actions.button} ${actions.secondary} ${actions.pill}`}
              href={user ? remotes.models.basePath : signInTo(remotes.models.basePath)}
            >
              {t('landing.models')}
            </a>
          </div>
        </div>
        <HeroArt />
      </div>

      <section className={styles.section} aria-labelledby={howId}>
        <h2 id={howId}>{t('landing.howTitle')}</h2>
        <ol className={styles.steps}>
          {steps.map((step) => (
            <li key={step.label} className={styles.step}>
              <h3>{step.title}</h3>
              <p className={styles.stepLabel}>{step.label}</p>
              <p className={actions.muted}>{step.text}</p>
            </li>
          ))}
        </ol>
        {showcaseVideos.map((video) => (
          <figure key={video.id} className={styles.video}>
            <video controls muted playsInline preload="none" poster={video.poster}>
              {video.sources.map((source) => (
                <source key={source.src} src={source.src} type={source.type} />
              ))}
              {video.captions ? <track kind="captions" src={video.captions} srcLang="cs" default /> : null}
            </video>
            <figcaption>{t('landing.videoCaption', { id: video.id })}</figcaption>
          </figure>
        ))}
      </section>

      <section className={styles.coop} aria-labelledby={coopId}>
        <div className={styles.coopText}>
          <div className={styles.coopHead}>
            {/* Meaningful image: the only place the logo stands alone (the header's copy is decorative next to the name). */}
            <img
              className={styles.logo}
              src="/icons/mish-logo-256.png"
              width={96}
              height={96}
              loading="lazy"
              decoding="async"
              alt={t('landing.logoAlt')}
            />
            <h2 id={coopId}>{t('landing.coopTitle')}</h2>
          </div>
          <p>{t('landing.coopText')}</p>
          <p>
            <a href={paths.info}>{t('landing.info')}</a>
          </p>
        </div>
        {/* Keeps its space while the counts load (no layout shift) and is gone when they could not be read. */}
        {summary.status === 'error' ? null : (
          <div className={styles.counts}>
            {counts.length > 0 ? (
              <dl className={styles.countList}>
                {counts.map((count) => (
                  <div key={count.label}>
                    <dt className={actions.muted}>{count.label}</dt>
                    <dd>{formatNumber(count.value, { locale: i18n.language })}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        )}
      </section>
    </ShellPage>
  );
}
