// Sample texts for stories. In the apps these come from the text catalogue (@mish/i18n, FE-06).
import type { AppFooterProps } from '../src/entries/app-footer';
import type { AppHeaderProps } from '../src/entries/app-header';
import type { PaginationLabels } from '../src/entries/pagination';

export const headerProps: AppHeaderProps = {
  brand: { label: 'MISH', href: '#' },
  navigationLabel: 'Hlavní navigace',
  skipLinkLabel: 'Přeskočit na obsah',
  navItems: [
    { id: 'chapters', label: 'Kapitoly', href: '#chapters', isCurrent: true },
    { id: 'models', label: 'Modely', href: '#models' },
    { id: 'quizzes', label: 'Kvízy', href: '#quizzes' },
  ],
};

export const footerProps: AppFooterProps = {
  navigationLabel: 'Povinné informace',
  operator: 'Univerzita Karlova, Lékařská fakulta v Hradci Králové',
  contact: { label: 'Kontakt provozovatele (doplní provozovatel)', href: 'mailto:kontakt@example.invalid' },
  links: {
    accessibility: { label: 'Prohlášení o přístupnosti', href: '#prohlaseni-o-pristupnosti' },
    privacy: { label: 'Ochrana osobních údajů', href: '#ochrana-osobnich-udaju' },
    cookies: { label: 'Cookies', href: '#cookies' },
    licences: { label: 'Licence a autorství', href: '#licence' },
  },
  meta: 'Verze 0.0.0',
};

export const paginationLabels: PaginationLabels = {
  navigation: 'Stránkování',
  previous: 'Předchozí strana',
  next: 'Další strana',
  page: (page) => `Strana ${page}`,
};
