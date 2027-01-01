import { useCallback, useId, useRef, useState } from 'react';
import type { Model } from '@mish/api-client/models';
import type { ModelViewerHandle } from '@mish/3d-viewer';
import { useTranslation } from '@mish/i18n';
import { ModelControl, type ModelControlAction } from '@mish/remote-kit/model-control';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Scene } from '../reader/Scene';
import type { AreaChoice } from './adapter';
import { areaAt, type MainAreas } from './findings';
import styles from './Editor.module.css';

/** The key of the chapter's own row, beside `''` and the subchapter ids. */
const MAIN_ROW = 'main';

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
  /**
   * In the outline: `main` is the chapter's model with what is said about the models, `rows` the shown part's own. Both
   * without a frame; without it the whole panel.
   */
  show?: 'main' | 'rows' | undefined;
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
  // The row whose model is previewed (`MAIN_ROW`, `''` for the introduction, or a subchapter): the preview shows the
  // model the row has now, and closes when it has none.
  const [previewRow, setPreviewRow] = useState<string | null>(null);
  const onAreas = useCallback(() => undefined, []);
  const { rows, mainModelId, subchapterModels, nameOf } = props;

  const fault = (key: string) =>
    props.faulty?.has(key) ? <span className={styles.lost}>{t('editor.models.faulty')}</span> : null;

  const modelOfRow = (key: string): string | null => {
    if (key === MAIN_ROW || key === '') return mainModelId;
    if (!rows.some((row) => row.id === key)) return null;
    return Object.hasOwn(subchapterModels, key) ? subchapterModels[key]! : mainModelId;
  };
  const previewId = previewRow === null ? null : modelOfRow(previewRow);
  // A model just chosen may not be read yet: that is not "not available".
  const previewRead = props.areasReady || props.models.some((m) => m.id === previewId);

  /** "Prohlédnout model": the viewer under the rows, and away again. */
  const previewAction = (key: string): ModelControlAction => {
    const shown = previewId !== null && previewId === modelOfRow(key);
    return {
      label: shown ? t('editor.models.hidePreview') : t('editor.models.preview'),
      run: () => setPreviewRow(shown ? null : key),
    };
  };

  /** The model is read and has no area to offer. */
  const withoutAreas = (modelId: string | null) =>
    props.areasReady && props.models.some((m) => m.id === modelId) && !props.choices.some((c) => c.modelId === modelId);

  /** "Hlavní oblast" of the model a row shows (CH-050): its actions, and what is said about it under the control. */
  const mainArea = (key: string, row: string, modelId: string | null, own: boolean) => {
    const area = areaAt(props.mainAreas, key);
    const offered = props.choices.filter((c) => c.modelId === modelId);
    const chosen = area && offered.find((c) => c.textureId === area.textureId && c.areaId === area.areaId);
    let text = '';
    if (chosen) text = t('editor.mainArea.value', { texture: chosen.textureName, area: chosen.areaName });
    // Not read (loading, or the lookup failed): nothing is said about what the model has.
    else if (area) text = props.areasReady ? t('editor.mainArea.lost') : t('editor.mainArea.pending');
    // Of the chapter's model the rows would all repeat it: the chapter's row says it for them.
    else if (own && withoutAreas(modelId)) text = t('editor.mainArea.noAreas');
    const actions: ModelControlAction[] = [];
    if (modelId && offered.length)
      actions.push({
        label: area ? t('editor.mainArea.change') : t('editor.mainArea.choose'),
        run: () => props.onChooseArea(key, row, modelId),
      });
    if (area)
      actions.push({
        label: t('editor.mainArea.remove'),
        run: () => {
          props.onRemoveArea(key);
          document.getElementById(modelRowId(props.id, key))?.focus();
        },
      });
    return {
      actions,
      said: text ? (
        <span className={`${styles.mainArea} ${area && !chosen && props.areasReady ? styles.lost : styles.muted}`}>
          {text}
        </span>
      ) : null,
    };
  };

  /** The control of the model a row holds: the chapter's model, or one of a subchapter's own. */
  const control = (
    row: string,
    id: string | undefined,
    empty: string,
    actions: readonly ModelControlAction[],
    invalid?: boolean,
  ) => (
    <ModelControl
      label={
        id
          ? t('editor.models.optionsOf', { shown: nameOf(id), row })
          : actions.length > 1
            ? t('editor.models.optionsOf', { shown: empty, row })
            : t('editor.models.chooseOf', { row })
      }
      model={id ? { id, name: nameOf(id), pictureId: props.models.find((m) => m.id === id)?.pictureId } : undefined}
      empty={actions.length > 1 ? empty : t('editor.models.choose')}
      hint={actions.length > 1 ? undefined : empty}
      actions={actions}
      invalid={invalid}
    />
  );

  /** The introduction has no model of its own: the chapter's, and its main area. */
  const introRow = () => {
    const name = t('editor.models.intro');
    const area = mainArea('', name, mainModelId, false);
    const actions = [...area.actions, ...(mainModelId ? [previewAction('')] : [])];
    return (
      <li id={modelRowId(props.id, '')} className={styles.modelRow} data-row="intro" tabIndex={-1}>
        <span className={styles.rowTitle}>
          {name} {fault('')}
        </span>
        {actions.length > 1 ? (
          control(name, undefined, t('editor.models.none'), actions)
        ) : (
          <span className={styles.muted}>{t('editor.models.none')}</span>
        )}
        {area.said}
      </li>
    );
  };

  const main = props.show !== 'rows';
  const parts = props.show !== 'main';
  const oneShown = props.show === 'rows' || (!props.show && props.only !== undefined);
  // A part without an introduction of its own: nothing to show under it.
  if (!main && props.only === '' && !props.intro && rows.length > 0) return null;

  return (
    <section
      id={main ? props.id : `${props.id}-shown`}
      className={props.show ? `${styles.plain} ${styles[props.show]}` : styles.panel}
      aria-labelledby={headingId}
      tabIndex={-1}
    >
      <div className={props.show ? styles.visuallyHidden : styles.panelHead}>
        <h2 id={headingId} className={styles.panelTitle}>
          {oneShown ? t('editor.parts.models') : t('editor.models.title')}
        </h2>
        {props.show || oneShown ? null : <span className={styles.muted}>{t('editor.models.subtitle')}</span>}
      </div>
      {!main ? null : props.loadError ? (
        <Notification tone="danger" title={t('editor.models.error')}>
          {props.loadError}
        </Notification>
      ) : null}
      {main && props.orphans.length > 0 ? (
        <Notification tone="warning" title={props.orphans[0]!} live="polite">
          {props.orphans.length > 1 ? props.orphans.slice(1).join(' ') : null}
        </Notification>
      ) : null}
      {main && props.dropped.length > 0 ? (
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
        {main ? (
          <li className={styles.modelRow} data-row="main">
            <span className={styles.rowTitle}>{t('editor.models.main')}</span>
            {control(
              t('editor.models.main'),
              mainModelId ?? undefined,
              t('editor.models.mainMissing'),
              [
                {
                  label: mainModelId ? t('editor.models.change') : t('editor.models.choose'),
                  run: () =>
                    props.onPick({ headingId: null, title: null, ...(mainModelId ? { selectedId: mainModelId } : {}) }),
                },
                ...(mainModelId ? [previewAction(MAIN_ROW)] : []),
              ],
              props.mainMissing,
            )}
            {withoutAreas(mainModelId) &&
            (props.intro || rows.some((row) => !Object.hasOwn(subchapterModels, row.id))) ? (
              <span className={`${styles.mainArea} ${styles.muted}`}>{t('editor.mainArea.noAreasMain')}</span>
            ) : null}
          </li>
        ) : null}
        {parts && props.intro && (props.only ?? '') === '' ? introRow() : null}
        {(parts ? rows : []).map((row, index) => {
          if (props.only !== undefined && props.only !== row.id) return null;
          const own = Object.hasOwn(subchapterModels, row.id) ? subchapterModels[row.id] : undefined;
          const shown = own ?? mainModelId;
          const title = row.title || t('editor.models.untitled');
          const label = t('editor.models.row', { number: index + 1, title });
          const area = mainArea(row.id, label, shown, own !== undefined);
          const actions: ModelControlAction[] = [
            {
              label: own
                ? t('editor.models.change')
                : mainModelId
                  ? t('editor.models.chooseOwn')
                  : t('editor.models.choose'),
              run: () => props.onPick({ headingId: row.id, title, ...(own ? { selectedId: own } : {}) }),
            },
            ...(own ? [{ label: t('editor.models.remove'), run: () => props.onRemove(row.id) }] : []),
            ...area.actions,
            ...(shown ? [previewAction(row.id)] : []),
          ];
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
              {control(label, own, t('editor.models.none'), actions)}
              {area.said}
            </li>
          );
        })}
      </ul>
      {parts && rows.length === 0 ? <p className={styles.muted}>{t('editor.models.noSubchapters')}</p> : null}
      {props.show ? null : <p className={styles.hint}>{t('editor.models.hint')}</p>}
      {previewId && previewRead ? (
        // The same viewer as the reader, loaded only when a preview is asked for (the editor route's 600 kB row).
        <Scene models={props.models} activeModelId={previewId} viewerRef={viewerRef} onAreas={onAreas} />
      ) : previewId ? (
        <p role="status" className={styles.muted}>
          {t('reader.model.loading')}
        </p>
      ) : null}
    </section>
  );
}
