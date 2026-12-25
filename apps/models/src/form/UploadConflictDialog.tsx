import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazyDialog } from '@mish/ui/notification';
import { useSizeText } from './fileText';
import type { PendingConflict } from './useUploads';

/** The dialogs of board MStavy2 "Soubory při nahrávání": second model / same name, and a GLB with its own textures. */
export function UploadConflictDialog({ pending }: { pending: PendingConflict | null }) {
  const { t } = useTranslation('models');
  const sizeText = useSizeText();
  if (!pending) return null;
  const { conflict, fileName, answer } = pending;
  if (conflict.kind === 'glb-textures')
    return (
      <LazyDialog
        isOpen
        onOpenChange={(open) => !open && answer('replace')}
        title={t('conflict.glb.title')}
        closeLabel={t('common.close')}
        actions={() => (
          <>
            <Button variant="secondary" onPress={() => answer('additional')}>
              {t('conflict.glb.additional')}
            </Button>
            <Button onPress={() => answer('replace')}>{t('conflict.glb.replace')}</Button>
          </>
        )}
      >
        <p>{t('conflict.glb.text', { model: conflict.model.file.name, count: conflict.embedded, file: fileName })}</p>
      </LazyDialog>
    );
  const existing = conflict.existing.file;
  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => !open && answer('keep')}
      title={
        conflict.kind === 'second-model'
          ? t('conflict.model.title', { name: existing.name })
          : t('conflict.duplicate.title', { name: existing.name })
      }
      closeLabel={t('common.close')}
      actions={() => (
        <>
          <Button variant="secondary" onPress={() => answer('keep')}>
            {t('conflict.keep')}
          </Button>
          <Button onPress={() => answer('replace')}>{t('conflict.replace')}</Button>
        </>
      )}
    >
      <p>
        {conflict.kind === 'second-model'
          ? t('conflict.model.text', { existing: existing.name, existingSize: sizeText(existing.size), file: fileName })
          : t('conflict.duplicate.text', { existing: existing.name, file: fileName })}
      </p>
    </LazyDialog>
  );
}
