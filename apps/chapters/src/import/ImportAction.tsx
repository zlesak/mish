import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useFlag } from '@mish/flags/web';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { hrefs } from '../routes';

// The dialog (upload, SSE, summary, the overlay) loads on the first click, never with the listing (nfr.md budgets).
// PV-12: the chapter editor opens the same dialog with a target through this one `import()`, so both share ONE chunk
// (a second import site would build a second copy of the dialog as another chunk and grow the remoteEntry).
export const MoodleImportDialog = lazyRetry(() => import('./MoodleImportDialog'));

/** Whether the Moodle import is switched on (D4 flag `chapters.moodle-import`; off = the route is 404 too). */
export const useMoodleImport = () => useFlag('chapters.moodle-import');

/**
 * "Importovat z Moodle" (board KDoplnky, M2-11): next to "Vytvořit kapitolu" in the listing and in the teacher's empty
 * state. After a successful import the editor opens with the new draft.
 */
export function ImportAction({ basePath }: { basePath: string }) {
  const { t } = useTranslation('chapters');
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onPress={() => setOpen(true)}>
        {t('import.open')}
      </Button>
      {open && (
        <LazySection onClose={() => setOpen(false)} fallback={null}>
          <MoodleImportDialog
            onClose={() => setOpen(false)}
            onOpenEditor={(chapterId) => {
              setOpen(false);
              void navigate(hrefs.edit(basePath, chapterId));
            }}
          />
        </LazySection>
      )}
    </>
  );
}
