import { useId } from 'react';
import { useAuth } from '@mish/auth';
import { useTranslation, type Language } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { accountUrl, roleGroups } from '../auth/config';
import actions from '../layout/actions.module.css';
import { ShellPage } from '../layout/ShellPage';
import { chooseLanguage, offeredLanguages } from '../prefs/language';
import { setThemeMode, themeModes, useThemeMode, type ThemeMode } from '../prefs/theme';
import styles from './ProfilePage.module.css';

/**
 * Můj profil (#62 for v1): the account (name, realm roles and where each comes from, D2), a link to Keycloak's
 * account console, appearance and language (remembered in this browser) and sign-out. "Moje studium" is v1.1.
 */
export function ProfilePage() {
  const { t, i18n } = useTranslation('shell');
  const { user, signOut } = useAuth();
  const { mode } = useThemeMode();
  const accountId = useId();
  const settingsId = useId();
  const origin = (role: string) =>
    t('profile.origin', { role, group: role in roleGroups ? roleGroups[role as keyof typeof roleGroups] : '' });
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
            <div>
              <dt>{t('profile.roles')}</dt>
              <dd>
                <ul className={styles.roles}>
                  {(user?.roles ?? []).map((role) => (
                    <li key={role}>
                      {t('profile.role', { role })} <span className={actions.hint}>· {origin(role)}</span>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          </dl>
          <p className={actions.hint}>
            {t('profile.manageHint')} <a href={accountUrl(window.location.origin)}>{t('profile.manage')}</a>
          </p>
        </section>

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
            className={`${actions.button} ${actions.secondary}`}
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
