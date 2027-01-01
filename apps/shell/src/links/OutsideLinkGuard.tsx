import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { reloadForRetry } from '../errors/retry';
import { outsideLinks } from './outsideLinks';

type Loaded = typeof import('./OutsideLinkDialog');

/** Shows the question about the link caught (outsideLinks); the dialog is loaded when first needed. */
export function OutsideLinkGuard() {
  const { t } = useTranslation('shell');
  const link = useSyncExternalStore(outsideLinks.subscribe, outsideLinks.link);
  const [loaded, setLoaded] = useState<Loaded>();
  useEffect(() => {
    if (!link || loaded) return;
    void import('./OutsideLinkDialog').then(setLoaded, (error: unknown) => {
      console.warn('loading the question about a link failed', error);
      outsideLinks.clear();
      // A module that failed to load may be kept as failed until the page is loaded anew (errors/retry.ts).
      showToast({
        tone: 'danger',
        title: t('outsideLink.failed'),
        action: { label: t('outsideLink.reload'), onPress: reloadForRetry },
      });
    });
  }, [link, loaded, t]);
  if (!link || !loaded) return null;
  return <loaded.OutsideLinkDialog link={link} />;
}
