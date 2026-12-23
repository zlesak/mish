import { Suspense, useId } from 'react';
import { useAuth } from '@mish/auth';
import { useTranslation, type Language } from '@mish/i18n';
import { Skeleton } from '@mish/ui/skeleton';
import { showToast } from '@mish/ui/toast';
import actions from '../layout/actions.module.css';
import { lazyOr, PartFailed } from '../errors/PartFailed';
import { ShellPage } from '../layout/ShellPage';
import { chooseLanguage, offeredLanguages } from '../prefs/language';
import { setThemeMode, themeModes, useThemeMode, type ThemeMode } from '../prefs/theme';
import styles from './ProfilePage.module.css';

/** A section whose code did not arrive keeps its heading: the message says of what. */
function FailedSection({ title }: { title: string }) {
  const id = useId();
  return (
    <section className={styles.panel} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <PartFailed />
    </section>
  );
}

function StudyFailed() {
  const { t } = useTranslation('shell');
  return <FailedSection title={t('profile.study.title')} />;
}

function DataFailed() {
  const { t } = useTranslation('shell');
  return <FailedSection title={t('profile.data.title')} />;
}

/** "Moje studium" (AN-6) is its own chunk: the profile loads without the API client of analytics. */
const MyStudy = lazyOr(() => import('./MyStudy'), StudyFailed);
/** "Data o mém učení" with the objection (AN-8): its own chunk too. */
const LearningData = lazyOr(() => import('./LearningData'), DataFailed);

/**
 * Můj profil (#62 for v1): the account (name only: neither roles nor the identity provider's account console are shown or
 * linked to), appearance and language (remembered in this browser) and sign-out, and for a student "Moje studium"
 * (AN-6) and "Data o mém učení" with the objection (AN-8). A teacher or an admin has neither: the learning records of
 * their own use are never made (AN-012), so they would only ever be empty.
 */
export function ProfilePage() {
  const { t, i18n } = useTranslation('shell');
  const { user, signOut, hasRole } = useAuth();
  const learner = !hasRole('teacher') && !hasRole('admin');
  const { mode } = useThemeMode();
  const accountId = useId();
  const settingsId = useId();
  return (
    <ShellPage title={t('profile.title')}>
      <div className={styles.stack}>
        <section className={styles.panel} aria-labelledby={accountId}>
          <h2 id={accountId}>{t('profile.account')}</h2>
          <dl className={styles.params}>
            <div>
              <dt>{t('profile.name')}</dt>
              <dd>{user?.name}</dd>
            </div>
          </dl>
        </section>

        {learner ? (
          <Suspense fallback={<Skeleton label={t('profile.study.loading')} rows={3} />}>
            <MyStudy />
          </Suspense>
        ) : null}

        {learner ? (
          <Suspense fallback={<Skeleton label={t('profile.data.loading')} rows={3} />}>
            <LearningData />
          </Suspense>
        ) : null}

        <section className={styles.panel} aria-labelledby={settingsId}>
          <h2 id={settingsId}>{t('profile.settings')}</h2>
          <Choice
            legend={t('profile.appearance')}
            name="theme"
            options={themeModes.map((value) => ({ value, label: t('profile.theme', { mode: value }) }))}
            value={mode}
            onChange={(value) => setThemeMode(value as ThemeMode)}
            hint={t('profile.themeHint')}
          />
          <Choice
            legend={t('profile.language')}
            name="language"
            options={offeredLanguages.map((value) => ({
              value,
              label: t('profile.languageName', { language: value }),
            }))}
            value={i18n.language}
            onChange={(value) => void chooseLanguage(i18n, value as Language)}
          />
        </section>

        <div>
          <button
            type="button"
            className={`${actions.button} ${actions.accent}`}
            onClick={() => signOut().catch(() => showToast({ tone: 'danger', title: t('account.signOutFailed') }))}
          >
            {t('profile.signOut')}
          </button>
        </div>
      </div>
    </ShellPage>
  );
}

function Choice({
  legend,
  name,
  options,
  value,
  onChange,
  hint,
}: {
  legend: string;
  name: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  hint?: string;
}) {
  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.legend}>{legend}</legend>
      <div className={styles.segments}>
        {options.map((option) => (
          <label key={option.value} className={styles.segment}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
      {hint ? <p className={actions.hint}>{hint}</p> : null}
    </fieldset>
  );
}
