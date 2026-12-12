import { useTranslation } from '@mish/i18n';
import actions from '../layout/actions.module.css';
import { ShellPage } from '../layout/ShellPage';
import type { InfoSection } from '../paths';
import styles from './InfoPage.module.css';

/**
 * Informace o aplikaci (#39): the target of the mandatory footer links and of the documentation icon, public without
 * sign-in. The texts are placeholders with the required structure; the operator writes and approves the final ones
 * (#136, M4), so every section says it is a placeholder.
 */
export function InfoPage() {
  const { t } = useTranslation('shell');
  const sections: { id: InfoSection; title: string; text: string }[] = [
    { id: 'pristupnost', title: t('info.accessibility'), text: t('info.accessibilityText') },
    { id: 'osobni-udaje', title: t('info.privacy'), text: t('info.privacyText') },
    // AN-8 (ADR 0008 R74): learning analytics, linked from the profile's "Data o mém učení"; final text #136 (M4).
    // "13 měsíců" in the text is ANALYTICS_RAW_RETENTION_DAYS (395, apps/api analytics/statements.ts) written out: the
    // page is public and prerendered, so it does not ask the API. A change of the retention (#110) changes this text.
    // The signed-in student sees the configured value in the profile (`retentionDays` of getMyLearningData).
    { id: 'analytika-uceni', title: t('info.analytics'), text: t('info.analyticsText') },
    { id: 'cookies', title: t('info.cookies'), text: t('info.cookiesText') },
    { id: 'licence', title: t('info.licences'), text: t('info.licencesText') },
    { id: 'dokumentace', title: t('info.docs'), text: t('info.docsText') },
    { id: 'kontakt', title: t('info.contact'), text: t('info.contactText') },
  ];
  return (
    <ShellPage title={t('info.title')}>
      <nav aria-label={t('info.contents')}>
        <ul className={styles.chips}>
          {sections.map((section) => (
            <li key={section.id}>
              <a href={`#${section.id}`}>{section.title}</a>
            </li>
          ))}
        </ul>
      </nav>
      {sections.map((section) => (
        <section key={section.id} id={section.id} className={styles.section} aria-labelledby={`${section.id}-title`}>
          <h2 id={`${section.id}-title`}>{section.title}</h2>
          <p className={actions.hint}>{t('info.placeholder')}</p>
          <p>{section.text}</p>
        </section>
      ))}
    </ShellPage>
  );
}
