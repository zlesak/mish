import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import { stopTour, tourRunning } from './state';

const loadHost = () => import('./TourHost');
type HostModule = Awaited<ReturnType<typeof loadHost>>;

function LoadedHost({ module }: { module: HostModule }) {
  const { TourHost } = module;
  return <TourHost />;
}

/**
 * Next to the routes (App), so the guided tour (#456) outlives the pages it walks through. Its code – the steps, the
 * orchestration and @mish/ui/tour – is a chunk of its own, loaded when the tour starts, never with the shell's start-up.
 * Loaded by hand, not with React.lazy: a failed load (a chunk gone after a release switch) shows a toast asking for a
 * reload and ends the tour instead of throwing during render.
 */
export function TourGate() {
  const { t, i18n } = useTranslation('shell');
  const running = useSyncExternalStore(tourRunning.subscribe, tourRunning.get, () => false);
  const [module, setModule] = useState<HostModule | null>(null);
  useEffect(() => {
    if (!running || module) return undefined;
    let live = true;
    // Its texts come with it, and a failure of either ends the tour the same way.
    Promise.all([loadHost(), i18n.loadNamespaces('tour')])
      .then(async ([loaded]) => {
        await loaded.requireTexts(i18n);
        if (live) setModule(loaded);
      })
      .catch((error: unknown) => {
        console.error('tour failed to load', error);
        showToast({ tone: 'danger', title: t('tour.failed') });
        stopTour();
      });
    return () => {
      live = false;
    };
  }, [running, module, t, i18n]);
  return running && module ? <LoadedHost module={module} /> : null;
}
