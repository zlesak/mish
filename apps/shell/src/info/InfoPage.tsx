import { useTranslation } from '@mish/i18n';
import { Fragment } from 'react';
import { WithContents } from '../layout/Contents';
import { ShellPage } from '../layout/ShellPage';
import type { InfoSection } from '../paths';
import { BROWSER_STORAGE } from './browserStorage';
import styles from './InfoPage.module.css';

/** The supervisory authority's own page on accessibility (NAV-025). */
const AUTHORITY_PAGE =
  'https://www.dia.gov.cz/cs/nase-cinnosti/na-cem-pracujeme/pristupnost-internetovych-stranek-a-mobilnich-aplikaci';

interface Section {
  id: InfoSection;
  title: string;
  text: string;
  more?: string[];
  link?: { href: string; label: string };
}

/**
 * Informace o aplikaci (#39): the target of the mandatory footer links and of the documentation icon, public without
 * sign-in. The texts are placeholders with the required structure; the operator writes and approves the final ones
 * (#136, M4), so every section says it is a placeholder.
 */
export function InfoPage() {
  const { t } = useTranslation('info');
  const sections: Section[] = [
    {
      id: 'accessibility',
      title: t('shell:info.accessibility'),
      text: t('info:accessibilityText'),
      more: [t('info:accessibilityStatus'), t('info:accessibilityComplaint')],
      link: { href: AUTHORITY_PAGE, label: t('info:accessibilityAuthorityPage') },
    },
    { id: 'privacy', title: t('shell:info.privacy'), text: t('info:privacyText') },
    // AN-8 (ADR 0008 R74): learning analytics, linked from the profile's "Data o mém učení"; final text #136 (M4).
    // "13 měsíců" in the text is ANALYTICS_RAW_RETENTION_DAYS (395, apps/api analytics/statements.ts) written out: the
    // page is public and prerendered, so it does not ask the API. A change of the retention (#110) changes this text.
    // The signed-in student sees the configured value in the profile (`retentionDays` of getMyLearningData).
    { id: 'learning-analytics', title: t('info:analytics'), text: t('info:analyticsText') },
    { id: 'cookies', title: t('shell:info.cookies'), text: t('info:cookiesText') },
    { id: 'licences', title: t('shell:info.licences'), text: t('info:licencesText') },
    { id: 'help', title: t('info:docs'), text: t('info:docsText') },
    { id: 'contact', title: t('shell:info.contact'), text: t('info:contactText') },
  ];
  // What the browser stores, a group at a time: what for and how long, with the technical names under it (#1003).
  const stored: Record<keyof typeof BROWSER_STORAGE, [title: string, text: string]> = {
    signIn: [t('info:storage.signIn.title'), t('info:storage.signIn.text')],
    tab: [t('info:storage.tab.title'), t('info:storage.tab.text')],
    settings: [t('info:storage.settings.title'), t('info:storage.settings.text')],
    work: [t('info:storage.work.title'), t('info:storage.work.text')],
    files: [t('info:storage.files.title'), t('info:storage.files.text')],
    measuring: [t('info:storage.measuring.title'), t('info:storage.measuring.text')],
  };
  return (
    <ShellPage title={t('info:title')}>
      <WithContents label={t('shell:info.contents')} items={sections}>
        {sections.map((section) => (
          <section
            key={section.id}
            id={section.id}
            tabIndex={-1}
            className={styles.section}
            aria-labelledby={`${section.id}-title`}
          >
            <h2 id={`${section.id}-title`}>{section.title}</h2>
            <p className={styles.placeholder}>{t('info:placeholder')}</p>
            <p>{section.text}</p>
            {section.more?.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
            {section.link && (
              <p>
                <a href={section.link.href}>{section.link.label}</a>
              </p>
            )}
            {section.id === 'cookies' &&
              Object.entries(BROWSER_STORAGE).map(([group, names]) => {
                const [title, text] = stored[group as keyof typeof BROWSER_STORAGE];
                return (
                  <Fragment key={group}>
                    <h3>{title}</h3>
                    <p>{text}</p>
                    {names.length > 0 && (
                      <p className={styles.names}>
                        {t('info:storage.names')} <code>{names.join(', ')}</code>
                      </p>
                    )}
                  </Fragment>
                );
              })}
          </section>
        ))}
      </WithContents>
    </ShellPage>
  );
}
