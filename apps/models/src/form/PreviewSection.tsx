// "Náhled": the model as the form would save it, shown when the teacher asks for it. What is set about the view
// (`children`) sits in a strip under it.
import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import type { Model, ModelOrientation } from '@mish/api-client/models';
import { buildTree, previewOf, type FileEntry, type GlbTextureMode } from './files';
import { KeepFocus } from './KeepFocus';
import styles from './ModelForm.module.css';

/** The model preview of the form (#241): its own chunk with the viewer, loaded only when the teacher opens it. */
const FormPreview = lazyRetry(() => import('./FormPreview'));

export function PreviewSection({
  baseId,
  ready,
  entries,
  mode,
  mainChoice,
  model,
  name,
  orientation,
  children,
}: {
  baseId: string;
  /** Every file passed the checks and the tree has no error. */
  ready: boolean;
  entries: readonly FileEntry[];
  mode: GlbTextureMode;
  mainChoice: string | null;
  model: Model | undefined;
  name: string;
  orientation: ModelOrientation | null;
  children: ReactNode;
}) {
  const { t } = useTranslation('models');
  const [previewOpen, setPreviewOpen] = useState(false);
  /** #795: opened once, the preview stays on offer while files are added, checked or refused. */
  const [previewSeen, setPreviewSeen] = useState(false);
  const previewHeadingRef = useRef<HTMLHeadingElement>(null);
  const [heldFiles, setHeldFiles] = useState<readonly FileEntry[]>([]);
  const [heldMode, setHeldMode] = useState<GlbTextureMode>('undecided');
  // #795: the preview's files – checked ones only, a replaced one until its successor is checked.
  const shown = previewOf(entries, heldFiles, heldMode, mainChoice, mode);
  if (shown.entries.length !== heldFiles.length || shown.entries.some((e, i) => e !== heldFiles[i]))
    setHeldFiles(shown.entries);
  if (shown.mode !== heldMode) setHeldMode(shown.mode);
  // #241: a preview is offered once the form is ready; then it stays (#795) as long as there is a checked model to show.
  const previewAvailable = ready || (previewSeen && buildTree(heldFiles, shown.mode, shown.mainKey).tree !== null);
  return (
    <section aria-labelledby={`${baseId}-preview`} className={styles.lookColumn}>
      <h3 id={`${baseId}-preview`} ref={previewHeadingRef} tabIndex={-1} className={styles.label}>
        {t('form.preview.title')}
      </h3>
      <div className={styles.stageBox}>
        <div className={previewOpen ? styles.sceneScreen : styles.stageScreen}>
          {previewAvailable ? (
            <KeepFocus fallbackRef={previewHeadingRef}>
              <Button
                variant="quiet"
                aria-expanded={previewOpen}
                onPress={() => {
                  setPreviewSeen(true);
                  setPreviewOpen((v) => !v);
                }}
              >
                {previewOpen ? t('form.preview.hide') : t('form.preview.show')}
              </Button>
              {previewOpen ? (
                <LazySection fallback={<Skeleton label={t('form.preview.loading')} rows={3} />}>
                  <FormPreview
                    // The kept array, not this render's: the preview reads its files again only when they change.
                    entries={heldFiles}
                    mode={shown.mode}
                    mainKey={shown.mainKey}
                    model={model}
                    name={name}
                    orientation={orientation}
                  />
                </LazySection>
              ) : null}
            </KeepFocus>
          ) : (
            <p className={styles.stageText}>{t('form.preview.notYet')}</p>
          )}
        </div>
        {children}
      </div>
    </section>
  );
}
