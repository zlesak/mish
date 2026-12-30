import { useState, useSyncExternalStore } from 'react';
import { useAuth, type AuthUser } from '@mish/auth';
import { hasCatalog, useTranslation } from '@mish/i18n';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import { isTourSeen, markTourSeen, TourOffer } from '@mish/ui/tour';
import { composeTour } from './definitions';
import { startTour, tourRunning } from './state';
import styles from './TourOfferSlot.module.css';

/** The width under which the header has the menu button (AppHeader.module.css). */
const PHONE = '(width < 40rem)';

const onPhoneChange = (listener: () => void) => {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener('change', listener);
  return () => query?.removeEventListener('change', listener);
};
const isPhone = () => window.matchMedia?.(PHONE).matches ?? false;

/** Whether this user has not seen the tour of their roles: the overview then asks for its texts beside its own. */
export const isOffered = (user: AuthUser): boolean => !isTourSeen(user.id, composeTour(user.roles).versions);

/**
 * The offer of the guided tour on the overview (#456), where the first sign-in lands (R54): "Chcete si prohlédnout
 * systém?" with "Prohlédnout systém" and "Teď ne". Shown until the user starts the tour or declines it (remembered per
 * user and tour version in this browser); it never starts the tour by itself. In the flow of the page, not over it,
 * so it covers nothing; it opens the page (the notice before the h1, #474), above what the cookie bar covers on a
 * phone. Decided in the page's first render (the seen state is read synchronously; @mish/ui/tour comes with the
 * overview's chunk, its texts with the overview's): an offer inserted after the first paint would push the overview down (CLS, perf.spec).
 */
export function TourOfferSlot() {
  const { user } = useAuth();
  const running = useSyncExternalStore(tourRunning.subscribe, tourRunning.get, () => false);
  const [declined, setDeclined] = useState(false);
  const phone = useSyncExternalStore(onPhoneChange, isPhone, () => false);

  if (!user || running || declined || !isOffered(user)) return null;
  const { versions } = composeTour(user.roles);
  return (
    <Offer
      phone={phone}
      onStart={() => {
        markTourSeen(user.id, versions);
        startTour();
      }}
      onDismiss={() => {
        markTourSeen(user.id, versions);
        setDeclined(true);
        // The pressed button is gone with the offer: the focus goes to the page, not to <body>.
        document.getElementById(MAIN_CONTENT_ID)?.focus();
      }}
    />
  );
}

function Offer({ phone, onStart, onDismiss }: { phone: boolean; onStart: () => void; onDismiss: () => void }) {
  const { t, i18n } = useTranslation('tour');
  // Without its texts there is no offer: the bar over the page says that some did not load and loads them again.
  if (!hasCatalog(i18n, 'tour')) return null;
  return (
    <section className={styles.offer} aria-label={t('offer.title')}>
      <TourOffer
        title={t('offer.title')}
        text={phone ? t('offer.textPhone') : t('offer.text')}
        startLabel={t('offer.start')}
        dismissLabel={t('offer.dismiss')}
        onStart={onStart}
        onDismiss={onDismiss}
      />
    </section>
  );
}
