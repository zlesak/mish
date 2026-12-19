import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { MAIN_CONTENT_ID } from '@mish/ui/page';
import type { TourOfferProps } from '@mish/ui/tour';
import { composeTour } from './definitions';
import { loadTour, startTour, tourRunning, type TourModule } from './state';

function LoadedOffer({ module, ...props }: TourOfferProps & { module: TourModule }) {
  const { TourOffer } = module;
  return <TourOffer {...props} />;
}

/**
 * The offer of the guided tour on the overview (#456), where the first sign-in lands (R54): "Chcete si prohlédnout
 * systém?" with "Prohlédnout systém" and "Teď ne". Shown until the user starts the tour or declines it (remembered per
 * user and tour version in this browser); it never starts the tour by itself. In the flow of the page, not over it,
 * so it covers nothing. A failed load of the tour's code shows no offer (the account menu still has the tour).
 */
export function TourOfferSlot() {
  const { t } = useTranslation('shell');
  const { user } = useAuth();
  const running = useSyncExternalStore(tourRunning.subscribe, tourRunning.get, () => false);
  const [module, setModule] = useState<TourModule | null>(null);
  const [declined, setDeclined] = useState(false);

  useEffect(() => {
    if (!user) return undefined;
    let live = true;
    loadTour().then(
      (loaded) => {
        if (live) setModule(loaded);
      },
      (error: unknown) => console.warn('tour offer not shown', error),
    );
    return () => {
      live = false;
    };
  }, [user]);

  if (!user || !module || running || declined) return null;
  const { versions } = composeTour(user.roles);
  if (module.isTourSeen(user.id, versions)) return null;
  return (
    <section aria-label={t('tour.offer.title')}>
      <LoadedOffer
        module={module}
        title={t('tour.offer.title')}
        text={t('tour.offer.text')}
        startLabel={t('tour.offer.start')}
        dismissLabel={t('tour.offer.dismiss')}
        onStart={() => {
          module.markTourSeen(user.id, versions);
          startTour();
        }}
        onDismiss={() => {
          module.markTourSeen(user.id, versions);
          setDeclined(true);
          // The pressed button is gone with the offer: the focus goes to the page, not to <body>.
          document.getElementById(MAIN_CONTENT_ID)?.focus();
        }}
      />
    </section>
  );
}
