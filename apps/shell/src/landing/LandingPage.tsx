import { BookOpen, Box, ListChecks } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { FacultyLogos } from '@mish/ui/landing-art';
import { formatNumber, useTranslation } from '@mish/i18n';
import { useAuth } from '@mish/auth';
import { RETURN_PARAM } from '../auth/config';
import actions from '../layout/actions.module.css';
import { HeroStage } from './HeroStage';
import { ModelPreview } from './ModelPreview';
import { ShellPage } from '../layout/ShellPage';
import { paths } from '../paths';
import { remotes } from '../remotes';
import styles from './LandingPage.module.css';
import { useSummary } from './useSummary';
import { heroStage } from './stage';
import { showcaseVideos, type ShowcaseVideo } from './videos';

/** Sign-in that comes back to `returnTo` (SignInPage: `?navrat=`, only a path of this origin). */
const signInTo = (returnTo: string) => `${paths.signIn}?${new URLSearchParams({ [RETURN_PARAM]: returnTo })}`;

/**
 * A step's silent loop: plays by itself, muted and inline; with reduced motion it is paused on its poster and gets
 * controls, so the visitor decides (WCAG 2.2.2). Its description is the accessible name.
 */
function StepVideo({ video, label }: { video: ShowcaseVideo; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || !window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    element.pause();
    element.controls = true;
  }, []);
  return (
    <video
      ref={ref}
      className={styles.stepMedia}
      aria-label={label}
      autoPlay
      loop
      muted
      playsInline
      preload="metadata"
      poster={video.poster}
    >
      {video.sources.map((source) => (
        <source key={source.src} src={source.src} type={source.type} />
      ))}
    </video>
  );
}

/**
 * Public landing page (#116, #254; design "Úvod"): what MISH is, where to start, how one studies with it, the
 * cooperation of the two faculties with the counts of published content (NAV-008) and a link to the information page
 * (#39). Pre-rendered at build (VO-06, landing/prerender.tsx) so the first paint needs no JS; the prerendered buttons are
 * the visitor's (sign-in), a signed-in user gets the overview and the models directly. The counts need the API: the
 * block keeps its space while they load and disappears when they cannot be read. The three study steps are a zigzag: text on one side,
 * the step's loop (when its files are in the release, videos.ts; none yet) on the other, the sides alternating.
 */
export function LandingPage() {
  const { t, i18n } = useTranslation('shell');
  const { user } = useAuth();
  const summary = useSummary();
  const howId = useId();
  const heroVideo = showcaseVideos.find((v) => v.id === 'hero');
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
    <ShellPage title={t('home.title')} centered>
      {/* A direct child of the page's main with order -1: above the h1 that the page template renders (design). */}
      <p className={styles.overline}>{t('landing.overline')}</p>
      <div className={styles.hero}>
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
        {user ? null : <p className={styles.signInHint}>{t('landing.signInHint')}</p>}
        {/* A loop of the viewer when its files are in the release (videos.ts, id `hero`), else the stage with a live
            model when the release has one (stage.ts, #295), else a drawing of it. */}
        <div className={styles.heroMedia}>
          {heroVideo ? (
            <StepVideo video={heroVideo} label={t('landing.videoCaption', { id: heroVideo.id })} />
          ) : heroStage ? (
            <HeroStage stage={heroStage} hint={t('landing.previewHint')} />
          ) : (
            <ModelPreview hint={t('landing.previewHint')} />
          )}
        </div>
        <ul className={styles.perks}>
          {[
            { Icon: Box, text: t('landing.perk1') },
            { Icon: BookOpen, text: t('landing.perk2') },
            { Icon: ListChecks, text: t('landing.perk3') },
          ].map(({ Icon, text }) => (
            <li key={text}>
              <Icon className={styles.perkIcon} aria-hidden="true" focusable="false" />
              {text}
            </li>
          ))}
        </ul>
      </div>

      <section className={styles.section} aria-labelledby={howId}>
        <h2 id={howId}>{t('landing.howTitle')}</h2>
        <ol className={styles.steps}>
          {steps.map((step, index) => {
            const video = showcaseVideos.find((v) => v.id === `step${index + 1}`);
            return (
              <li key={step.label} className={styles.step}>
                <div className={styles.stepText}>
                  <p className={styles.stepLabel}>{step.label}</p>
                  <h3>{step.title}</h3>
                  <p className={actions.muted}>{step.text}</p>
                </div>
                {/* The picture of a step: a short silent loop when its files are in the release (videos.ts), else the
                    step's number on a tinted panel, so the zigzag keeps its shape. */}
                {video ? (
                  <StepVideo video={video} label={t('landing.videoCaption', { id: video.id })} />
                ) : (
                  <div className={styles.stepMedia} aria-hidden="true">
                    <span className={styles.stepNumber}>{index + 1}</span>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </section>

      <section className={styles.coop} aria-labelledby={coopId}>
        <div className={styles.coopText}>
          <h2 id={coopId}>{t('landing.coopTitle')}</h2>
          <p>{t('landing.coopText')}</p>
          <FacultyLogos
            newWindow={t('landing.newWindow')}
            faculties={[
              {
                id: 'fim-uhk',
                name: t('landing.facultyFimAlt'),
                href: 'https://www.uhk.cz/cs/fakulta-informatiky-a-managementu',
              },
              { id: 'lfhk', name: t('landing.facultyLfhkAlt'), href: 'https://www.lfhk.cuni.cz/' },
            ]}
          />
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
