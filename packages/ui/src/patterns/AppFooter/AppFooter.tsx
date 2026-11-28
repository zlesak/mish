import styles from './AppFooter.module.css';

export interface FooterLink {
  label: string;
  href: string;
}

export interface AppFooterProps {
  /** Name of the footer navigation, e.g. "Povinné informace". */
  navigationLabel: string;
  /** Operator identification (#39), e.g. "Univerzita Karlova, Lékařská fakulta v Hradci Králové". */
  operator: string;
  /** Operator contact: label and a mailto:/https: link (#39). */
  contact: FooterLink;
  /**
   * Mandatory links on every page (#39, act 99/2019 Sb., decree 515/2020 Sb., GDPR, cookies, licences). All four are
   * required by the type; pages are placeholders until the texts are approved (#136).
   */
  links: {
    accessibility: FooterLink;
    privacy: FooterLink;
    cookies: FooterLink;
    licences: FooterLink;
  };
  /** Optional line, e.g. version of the release. */
  meta?: string;
}

/** Footer with the mandatory links (#39); rendered by the page template on every page. */
export function AppFooter({ navigationLabel, operator, contact, links, meta }: AppFooterProps) {
  const ordered = [links.accessibility, links.privacy, links.cookies, links.licences];
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.operator}>
          <p className={styles.operatorName}>{operator}</p>
          <p>
            <a href={contact.href} className={styles.link}>
              {contact.label}
            </a>
          </p>
        </div>
        <nav aria-label={navigationLabel}>
          <ul className={styles.links}>
            {ordered.map((link) => (
              <li key={link.href}>
                <a href={link.href} className={styles.link}>
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        {meta ? <p className={styles.meta}>{meta}</p> : null}
      </div>
    </footer>
  );
}
