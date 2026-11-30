import { useCallback, useId, useRef, useState } from 'react';
import type { Model } from '@mish/api-client/models';
import type { ModelViewerHandle } from '@mish/3d-viewer';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Scene } from '../reader/Scene';
import styles from './Editor.module.css';

export interface SubchapterRow {
  /** Block id of the level-1 heading (the stable subchapter id, #50). */
  id: string;
  title: string;
}

export interface ModelsPanelProps {
  id: string;
  rows: readonly SubchapterRow[];
  mainModelId: string | null;
  subchapterModels: Readonly<Record<string, string>>;
  /** Name of a model, or undefined while unknown (not loaded yet, or not available to this teacher). */
  modelName: (modelId: string) => string | undefined;
  /** The chapter's models as `listModelsByIds` returned them (for the preview). */
  models: readonly Model[];
  /** Sentences of SUBCHAPTER_MODEL_ORPHANED findings: deleted headings that had a model. */
  orphans: readonly string[];
  loadError: string | null;
  onPick: (target: { headingId: string | null; title: string | null; selectedId?: string }) => void;
  onRemove: (headingId: string) => void;
}

/**
 * "Modely podkapitol" (#50, board KEditor): the main model of the chapter and one row per subchapter (level-1
 * heading, CH-015), each with its own model or the main one. Rows follow the headings by block id, so renaming or
 * moving a heading keeps its model; a deleted heading's model is announced here and in Kontrola before saving drops it.
 */
export function ModelsPanel(props: ModelsPanelProps) {
  const { t } = useTranslation('chapters');
  const headingId = useId();
  const viewerRef = useRef<ModelViewerHandle>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const onAreas = useCallback(() => undefined, []);
  const { rows, mainModelId, subchapterModels, modelName } = props;
  const nameOrUnknown = (id: string) => modelName(id) ?? t('editor.models.unknown');

  const modelCell = (id: string | undefined, empty: string) =>
    id ? (
      <span className={styles.modelName}>
        {nameOrUnknown(id)}
        <Button
          variant="quiet"
          aria-pressed={previewId === id}
          aria-label={t('editor.models.previewOf', { name: nameOrUnknown(id) })}
          onPress={() => setPreviewId((current) => (current === id ? null : id))}
        >
          {previewId === id ? t('editor.models.hidePreview') : t('editor.models.preview')}
        </Button>
      </span>
    ) : (
      <span className={styles.muted}>{empty}</span>
    );

  return (
    <section id={props.id} className={styles.panel} aria-labelledby={headingId} tabIndex={-1}>
      <div className={styles.panelHead}>
        <h2 id={headingId} className={styles.panelTitle}>
          {t('editor.models.title')}
        </h2>
        <span className={styles.muted}>{t('editor.models.subtitle')}</span>
      </div>
      {props.loadError ? (
        <Notification tone="danger" title={t('editor.models.error')}>
          {props.loadError}
        </Notification>
      ) : null}
      {props.orphans.length > 0 ? (
        <Notification tone="warning" title={props.orphans[0]!} live="polite">
          {props.orphans.length > 1 ? props.orphans.slice(1).join(' ') : null}
        </Notification>
      ) : null}
      <ul className={styles.modelRows}>
        <li className={styles.modelRow} data-row="main">
          <span className={styles.rowTitle}>{t('editor.models.main')}</span>
          {modelCell(mainModelId ?? undefined, t('editor.models.mainMissing'))}
          <span className={styles.rowActions}>
            <Button
              variant={mainModelId ? 'quiet' : 'secondary'}
              aria-label={
                mainModelId
                  ? t('editor.models.changeOf', { row: t('editor.models.main') })
                  : t('editor.models.chooseOf', { row: t('editor.models.main') })
              }
              onPress={() =>
                props.onPick({ headingId: null, title: null, ...(mainModelId ? { selectedId: mainModelId } : {}) })
              }
            >
              {mainModelId ? t('editor.models.change') : t('editor.models.choose')}
            </Button>
          </span>
        </li>
        {rows.map((row, index) => {
          const own = Object.hasOwn(subchapterModels, row.id) ? subchapterModels[row.id] : undefined;
          const title = row.title || t('editor.models.untitled');
          const label = t('editor.models.row', { number: index + 1, title });
          return (
            <li key={row.id} className={own ? styles.modelRow : styles.modelRowEmpty} data-row={row.id}>
              <span className={styles.rowTitle}>{label}</span>
              {modelCell(own, t('editor.models.none'))}
              <span className={styles.rowActions}>
                <Button
                  variant={own ? 'quiet' : 'secondary'}
                  aria-label={
                    own ? t('editor.models.changeOf', { row: label }) : t('editor.models.chooseOf', { row: label })
                  }
                  onPress={() => props.onPick({ headingId: row.id, title, ...(own ? { selectedId: own } : {}) })}
                >
                  {own ? t('editor.models.change') : t('editor.models.choose')}
                </Button>
                {own ? (
                  <Button
                    variant="quiet"
                    aria-label={t('editor.models.removeOf', { row: label })}
                    onPress={() => props.onRemove(row.id)}
                  >
                    {t('editor.models.remove')}
                  </Button>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      {rows.length === 0 ? <p className={styles.muted}>{t('editor.models.noSubchapters')}</p> : null}
      <p className={styles.hint}>{t('editor.models.hint')}</p>
      {previewId ? (
        // The same viewer as the reader, loaded only when a preview is asked for (the editor route's 600 kB row).
        <Scene models={props.models} activeModelId={previewId} viewerRef={viewerRef} onAreas={onAreas} />
      ) : null}
    </section>
  );
}
