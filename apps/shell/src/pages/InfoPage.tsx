import { useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';

/** Target of the mandatory footer links (#39). The texts wait for approval (#136); until then each section says so. */
export function InfoPage() {
  const { t } = useTranslation('shell');
  const sections = [
    { id: 'pristupnost', title: t('info.accessibility') },
    { id: 'osobni-udaje', title: t('info.privacy') },
    { id: 'cookies', title: t('info.cookies') },
    { id: 'licence', title: t('info.licences') },
    { id: 'kontakt', title: t('info.contact') },
  ];
  return (
    <ShellPage title={t('info.title')}>
      {sections.map((section) => (
        <section key={section.id} id={section.id} aria-labelledby={`${section.id}-title`}>
          <h2 id={`${section.id}-title`}>{section.title}</h2>
          <p>{t('info.pending')}</p>
        </section>
      ))}
    </ShellPage>
  );
}
