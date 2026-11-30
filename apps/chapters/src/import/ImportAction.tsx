import { lazy, Suspense, useState } from 'react';
import { useNavigate } from 'react-router';
import { useFlag } from '@mish/flags/web';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { hrefs } from '../routes';

// The dialog (upload, SSE, summary, the overlay) loads on the first click, never with the listing (nfr.md budgets).
const MoodleImportDialog = lazy(() => import('./MoodleImportDialog'));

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
        <Suspense fallback={null}>
          <MoodleImportDialog
            onClose={() => setOpen(false)}
            onOpenEditor={(chapterId) => {
              setOpen(false);
              void navigate(hrefs.edit(basePath, chapterId));
            }}
          />
        </Suspense>
      )}
    </>
  );
}
