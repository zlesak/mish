import { useId } from 'react';
import { useTranslation } from '@mish/i18n';
import actions from '../layout/actions.module.css';
import { ShellPage } from '../layout/ShellPage';
import { paths } from '../paths';
import { remotes } from '../remotes';
import styles from './LandingPage.module.css';
import { showcaseVideos } from './videos';

/**
 * Public landing page (#116): what MISH is, where to start, the cooperation of the two faculties and a link to the
 * information page (#39). Pre-rendered at build (VO-06, landing/prerender.tsx) so the first paint needs no JS. A
 * showcase video appears only when its files are in the release (videos.ts; none in M1).
 */
export function LandingPage() {
  const { t } = useTranslation('shell');
  const howId = useId();
  const coopId = useId();
  const steps = [
    { label: t('landing.step1Label'), title: t('landing.step1Title'), text: t('landing.step1Text') },
    { label: t('landing.step2Label'), title: t('landing.step2Title'), text: t('landing.step2Text') },
    { label: t('landing.step3Label'), title: t('landing.step3Title'), text: t('landing.step3Text') },
  ];
  return (
    <ShellPage title={t('home.title')}>
      <div className={styles.hero}>
        <p className={styles.overline}>{t('landing.overline')}</p>
        <p className={styles.lead}>{t('landing.lead')}</p>
        <div className={actions.row}>
          <a className={`${actions.button} ${actions.accent} ${actions.pill}`} href={remotes.chapters.basePath}>
            {t('landing.start')}
          </a>
          <a className={`${actions.button} ${actions.secondary} ${actions.pill}`} href={remotes.models.basePath}>
            {t('landing.models')}
          </a>
        </div>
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
        <h2 id={coopId}>{t('landing.coopTitle')}</h2>
        <p>{t('landing.coopText')}</p>
        <p>
          <a href={paths.info}>{t('landing.info')}</a>
        </p>
      </section>
    </ShellPage>
  );
}
