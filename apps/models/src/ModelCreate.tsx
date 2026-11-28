import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';

/** Placeholder of the teacher-only upload page (#23): the route exists so the shell's role guard is proven (W10). */
export function ModelCreate({ Page, RequireRole }: RemoteAppProps) {
  const { t } = useTranslation('models');
  return (
    <RequireRole role="teacher">
      <Page title={t('create.title')}>
        <p>{t('create.pending')}</p>
      </Page>
    </RequireRole>
  );
}
