import { useCallback, useId, useRef, useState } from 'react';
import type { Model } from '@mish/api-client/models';
import type { ModelViewerHandle } from '@mish/3d-viewer';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Scene } from '../reader/Scene';
import type { AreaChoice } from './adapter';
import { areaAt, type MainAreas } from './findings';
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
  /** What to show for a model: its name, "loading" while its lookup runs, or "not available" once it found nothing (#426). */
  nameOf: (modelId: string) => string;
  /** The chapter's models as `listModelsByIds` returned them (for the preview). */
  models: readonly Model[];
  /** Sentences of SUBCHAPTER_MODEL_ORPHANED findings: deleted headings that had a model. */
  orphans: readonly string[];
  loadError: string | null;
  /** CH-050: the main areas, the areas of the chapter's models, and whether those are read. */
  mainAreas: MainAreas;
  choices: readonly AreaChoice[];
  areasReady: boolean;
  /** The chapter has an introduction (or a main area for it): it gets a row of its own. */
  intro: boolean;
  /** Main areas the last change of a model took away, by row and area name; null = none. */
  dropped: readonly { key: string; row: string; area: string }[];
  /** "Vrátit zpět" and the first row it brings an area back to; absent when it could bring nothing back. */
  undo?: { back: string; run: () => void } | undefined;
  onChooseArea: (key: string, row: string, modelId: string) => void;
  onRemoveArea: (key: string) => void;
  onPick: (target: { headingId: string | null; title: string | null; selectedId?: string }) => void;
  onRemove: (headingId: string) => void;
  /** Editing by subchapter (CH-060): the row of this one only (`''` = the introduction), with the chapter's model. */
  only?: string | undefined;
  /** After a refused save: the rows that hold what refused it, and whether the chapter's model is missing. */
  faulty?: ReadonlySet<string> | undefined;
  mainMissing?: boolean;
}

/** The row of a subchapter (or of the introduction, `''`), to give it the focus. */
export const modelRowId = (panelId: string, key: string) => `${panelId}-row-${key || 'intro'}`;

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
  const { rows, mainModelId, subchapterModels, nameOf } = props;

  const fault = (key: string) =>
    props.faulty?.has(key) ? <span className={styles.lost}>{t('editor.models.faulty')}</span> : null;

  const modelCell = (id: string | undefined, empty: string, tone = styles.muted) =>
    id ? (
      <span className={styles.modelName}>
        <span className={styles.itemName}>{nameOf(id)}</span>
        <Button
          variant="quiet"
          aria-pressed={previewId === id}
          aria-label={t('editor.models.previewOf', { name: nameOf(id) })}
          onPress={() => setPreviewId((current) => (current === id ? null : id))}
        >
          {previewId === id ? t('editor.models.hidePreview') : t('editor.models.preview')}
        </Button>
      </span>
    ) : (
      <span className={tone}>{empty}</span>
    );

  /** "Hlavní oblast" of the model a row shows (CH-050): chosen, lost with its model, or not there to choose. */
  const mainArea = (key: string, row: string, modelId: string | null) => {
    const area = areaAt(props.mainAreas, key);
    const offered = props.choices.filter((c) => c.modelId === modelId);
    const known = props.areasReady && props.models.some((m) => m.id === modelId);
    if (!area && !offered.length && !known) return null;
    const chosen = area && offered.find((c) => c.textureId === area.textureId && c.areaId === area.areaId);
    let text = offered.length ? t('editor.mainArea.none') : t('editor.mainArea.noAreas');
    if (chosen) text = t('editor.mainArea.value', { texture: chosen.textureName, area: chosen.areaName });
    // Not read (loading, or the lookup failed): nothing is said about what the model has.
    else if (area) text = props.areasReady ? t('editor.mainArea.lost') : t('editor.mainArea.pending');
    return (
      <div className={styles.mainArea}>
        <span className={area && !chosen && props.areasReady ? styles.lost : styles.muted}>{text}</span>
        {modelId && offered.length ? (
          <Button
            variant="quiet"
            aria-label={area ? t('editor.mainArea.changeOf', { row }) : t('editor.mainArea.chooseOf', { row })}
            onPress={() => props.onChooseArea(key, row, modelId)}
          >
            {area ? t('editor.mainArea.change') : t('editor.mainArea.choose')}
          </Button>
        ) : null}
        {area ? (
          <Button
            variant="quiet"
            aria-label={t('editor.mainArea.removeOf', { row })}
            onPress={() => {
              props.onRemoveArea(key);
              document.getElementById(modelRowId(props.id, key))?.focus();
            }}
          >
            {t('editor.mainArea.remove')}
          </Button>
        ) : null}
      </div>
    );
  };

  return (
    <section id={props.id} className={styles.panel} aria-labelledby={headingId} tabIndex={-1}>
      <div className={styles.panelHead}>
        <h2 id={headingId} className={styles.panelTitle}>
          {props.only === undefined ? t('editor.models.title') : t('editor.parts.models')}
        </h2>
        {props.only === undefined ? <span className={styles.muted}>{t('editor.models.subtitle')}</span> : null}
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
      {props.dropped.length > 0 ? (
        <Notification
          tone="warning"
          title={t('editor.mainArea.dropped', { count: props.dropped.length })}
          live="polite"
          action={
            props.undo ? (
              <Button
                variant="secondary"
                onPress={() => {
                  // The notice goes with its button: the focus moves to the first row that gets its area back.
                  const row = document.getElementById(modelRowId(props.id, props.undo!.back));
                  (row ?? document.getElementById(props.id))?.focus();
                  props.undo!.run();
                }}
              >
                {t('editor.mainArea.undo')}
              </Button>
            ) : undefined
          }
        >
          {props.dropped.map(({ row, area }) => t('editor.mainArea.droppedItem', { row, area })).join(' ')}
        </Notification>
      ) : null}
      <ul className={styles.modelRows}>
        <li className={styles.modelRow} data-row="main">
          <span className={styles.rowTitle}>{t('editor.models.main')}</span>
          {modelCell(
            mainModelId ?? undefined,
            t('editor.models.mainMissing'),
            props.mainMissing ? styles.lost : styles.muted,
          )}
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
        {props.intro && (props.only ?? '') === '' ? (
          <li id={modelRowId(props.id, '')} className={styles.modelRow} data-row="intro" tabIndex={-1}>
            <span className={styles.rowTitle}>
              {t('editor.models.intro')} {fault('')}
            </span>
            <span className={styles.muted}>{t('editor.models.none')}</span>
            {mainArea('', t('editor.models.intro'), mainModelId)}
          </li>
        ) : null}
        {rows.map((row, index) => {
          if (props.only !== undefined && props.only !== row.id) return null;
          const own = Object.hasOwn(subchapterModels, row.id) ? subchapterModels[row.id] : undefined;
          const title = row.title || t('editor.models.untitled');
          const label = t('editor.models.row', { number: index + 1, title });
          return (
            <li
              key={row.id}
              id={modelRowId(props.id, row.id)}
              className={own ? styles.modelRow : styles.modelRowEmpty}
              data-row={row.id}
              tabIndex={-1}
            >
              <span className={styles.rowTitle}>
                {label} {fault(row.id)}
              </span>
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
              {mainArea(row.id, label, own ?? mainModelId)}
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
