import { Suspense, useId } from 'react';
import { useAuth } from '@mish/auth';
import { useTranslation, type Language } from '@mish/i18n';
import { Skeleton } from '@mish/ui/skeleton';
import { requestSignOut } from '../auth/signOut';
import { dataNoticeKind, DataNoticeText, type DataNoticeKind } from '../dataNotice/DataNoticeText';
import actions from '../layout/actions.module.css';
import { WithContents } from '../layout/Contents';
import { lazyOr, PartFailed } from '../errors/PartFailed';
import { ShellPage } from '../layout/ShellPage';
import { chooseLanguage, offeredLanguages } from '../prefs/language';
import { infoHref } from '../paths';
import { setThemeMode, themeModes, useThemeMode, type ThemeMode } from '../prefs/theme';
import styles from './ProfilePage.module.css';

/** A section whose code did not arrive keeps its heading: the message says of what. */
function FailedSection({ title }: { title: string }) {
  const id = useId();
  return (
    <section className={styles.panel} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <PartFailed name={title} />
    </section>
  );
}

function StudyFailed() {
  const { t } = useTranslation('study');
  return <FailedSection title={t('study:title')} />;
}

function DataFailed() {
  const { t } = useTranslation('profile');
  return <FailedSection title={t('profile:data.title')} />;
}

function GroupsFailed() {
  const { t } = useTranslation('profile');
  return <FailedSection title={t('profile:groups.title')} />;
}

/** "Moje skupiny" (#1057): its own chunk, so the profile loads without the API client of courses. */
const MyGroups = lazyOr(() => import('./MyGroups'), GroupsFailed);
/** "Moje studium" (AN-6) is its own chunk: the profile loads without the API client of analytics. */
const MyStudy = lazyOr(() => import('./MyStudy'), StudyFailed);
/** "Data o mém učení" with the objection (AN-8): its own chunk too. */
const LearningData = lazyOr(() => import('./LearningData'), DataFailed);

/** A teacher's or an admin's words of the notice at the first sign-in, to be found again (AN-070). */
function StaffData({ kind }: { kind: DataNoticeKind }) {
  const { t } = useTranslation('study');
  const id = useId();
  return (
    <section id="learning-data" tabIndex={-1} className={styles.panel} aria-labelledby={id}>
      <h2 id={id}>{t('study:notice.staff.title')}</h2>
      <DataNoticeText kind={kind} />
      <p>
        <a href={infoHref('learning-analytics')}>{t('study:notice.more')}</a>
      </p>
    </section>
  );
}

/**
 * Můj profil (#62 for v1): the name above the page (name only: neither roles nor the identity provider's account console are shown or
 * linked to), appearance and language (remembered in this browser) and sign-out, and for a student "Moje studium"
 * (AN-6) and "Data o mém učení" with the objection (AN-8). A teacher or an admin has neither: the learning records of
 * their own use are never made (AN-012), so they would only ever be empty; they get what the notice at the first
 * sign-in said (AN-070). A student's sections have contents at the side (#666).
 */
export function ProfilePage() {
  const { t, i18n } = useTranslation(['profile', 'study']);
  const { user, hasRole } = useAuth();
  const learner = !hasRole('teacher') && !hasRole('admin');
  const { mode } = useThemeMode();
  const settingsId = useId();
  const sections = (
    <>
      {/* The anchor stands outside the lazy part, so it is there while the code of the section is on its way. */}
      {learner ? (
        <div id="study" className={styles.anchor} tabIndex={-1}>
          <Suspense
            fallback={
              <div data-profile-waiting>
                <Skeleton label={t('study:loading')} rows={3} />
              </div>
            }
          >
            <MyStudy />
          </Suspense>
        </div>
      ) : null}

      {learner ? (
        <div id="groups" className={styles.anchor} tabIndex={-1}>
          <Suspense
            fallback={
              <div data-profile-waiting>
                <Skeleton label={t('profile:groups.loading')} rows={2} />
              </div>
            }
          >
            <MyGroups />
          </Suspense>
        </div>
      ) : null}

      {learner ? (
        <div id="learning-data" className={styles.anchor} tabIndex={-1}>
          <Suspense
            fallback={
              <div data-profile-waiting>
                <Skeleton label={t('profile:data.loading')} rows={3} />
              </div>
            }
          >
            <LearningData />
          </Suspense>
        </div>
      ) : (
        <StaffData kind={dataNoticeKind(hasRole)} />
      )}

      <section id="settings" tabIndex={-1} className={styles.panel} aria-labelledby={settingsId}>
        <h2 id={settingsId}>{t('profile:settings')}</h2>
        <Choice
          legend={t('profile:appearance')}
          name="theme"
          options={themeModes.map((value) => ({ value, label: t('profile:theme', { mode: value }) }))}
          value={mode}
          onChange={(value) => setThemeMode(value as ThemeMode)}
          hint={t('profile:themeHint')}
        />
        <Choice
          legend={t('profile:language')}
          name="language"
          options={offeredLanguages.map((value) => ({
            value,
            label: t('profile:languageName', { language: value }),
          }))}
          value={i18n.language}
          onChange={(value) => void chooseLanguage(i18n, value as Language)}
        />
      </section>

      <div className={styles.signOut}>
        <button type="button" className={`${actions.button} ${actions.secondary}`} onClick={() => requestSignOut(t)}>
          {t('profile:signOut')}
        </button>
      </div>
    </>
  );
  return (
    <ShellPage title={t('profile:title')}>
      <dl className={styles.name}>
        <dt>{t('profile:name')}</dt>
        <dd>{user?.name}</dd>
      </dl>
      {learner ? (
        <div className={styles.learner}>
          <WithContents
            label={t('shell:info.contents')}
            narrow="hidden"
            items={[
              { id: 'study', title: t('study:title') },
              { id: 'groups', title: t('profile:groups.title') },
              { id: 'learning-data', title: t('profile:data.title') },
              { id: 'settings', title: t('profile:settings') },
            ]}
          >
            {sections}
          </WithContents>
        </div>
      ) : (
        <div className={styles.stack}>{sections}</div>
      )}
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
