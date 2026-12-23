import { useEffect, useId, useState } from 'react';
import { authFetch } from '@mish/auth';
import { useGetModelSelectionHeatmap, type HeatmapCell } from '@mish/api-client/analytics';
import type { Model } from '@mish/api-client/models';
import { useFormat, useTranslation } from '@mish/i18n';
import { modelFileUrl, type RgbaImage } from '@mish/model-files';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { ScrollRegion } from '@mish/ui/scroll-region';
import { Skeleton } from '@mish/ui/skeleton';
import { useProblemText } from '../common/problem';
import {
  areaOfCells,
  bandLabel,
  bandRank,
  CELL_EDGE,
  CELL_HALO,
  cellKey,
  cellOpacity,
  cellPosition,
  cellRect,
  GRID,
  MAX_TABLE_CELLS,
  tableCells,
} from './heatmapLayer';
import styles from './SelectionHeatmap.module.css';

/** Longest side the mask is decoded at to name the cells' areas (16 px per cell; nearest-neighbour keeps colours exact). */
const DECODE_SIDE = 512;

type AreasTexture = {
  id: string;
  name: string;
  textureFileId: string;
  areas: { areaId: string; color: string; name: string }[];
};

/**
 * "Výběry studentů na textuře" (PV-9, #326, ADR 0009 R90): where students clicked on an areas texture in the model
 * detail, for whoever manages the model (AN-066; the API decides anyway). Off until the teacher turns it on, so nothing
 * is fetched and nothing shows on a shared screen by itself. Below 5 students only "Zatím málo dat" (AN-067, the
 * server's null). The map is the texture's picture with a 32 × 32 layer for the eye (`aria-hidden`); the table carries
 * the same cells for everyone: the busiest 20 at first, every cell of the layer after "show all". The area of a cell comes from the mask in this browser: the server
 * leaves `areaId` null (it does not decode pictures).
 */
export default function SelectionHeatmap({ model }: { model: Model }) {
  const { t } = useTranslation('analytics');
  const textures = (model.otherTextures ?? []).flatMap((tx, i): AreasTexture[] =>
    tx.id && tx.textureFileId
      ? [
          {
            id: tx.id,
            name: tx.name || t('heatmap.unnamedTexture', { n: i + 1 }),
            textureFileId: tx.textureFileId,
            areas: tx.areas ?? [],
          },
        ]
      : [],
  );
  const [on, setOn] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const selectId = useId();
  // Picks are recorded only on an areas texture (the viewer sends none for the main one): without one, nothing to show.
  if (!model.id || textures.length === 0) return null;
  const texture = textures.find((tx) => tx.id === chosen) ?? textures[0]!;
  return (
    <section aria-labelledby="selection-heatmap-title" className={styles.panel}>
      <h2 id="selection-heatmap-title" className={styles.title}>
        {t('heatmap.title')}
      </h2>
      <p className={styles.intro}>{t('heatmap.intro')}</p>
      <div className={styles.controls}>
        <Button variant="secondary" aria-pressed={on} onPress={() => setOn((v) => !v)}>
          {t('heatmap.show')}
        </Button>
        {on && textures.length > 1 ? (
          <div className={styles.field}>
            <label htmlFor={selectId}>{t('heatmap.texture')}</label>
            <select id={selectId} value={texture.id} onChange={(e) => setChosen(e.currentTarget.value)}>
              {textures.map((tx) => (
                <option key={tx.id} value={tx.id}>
                  {tx.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      {on ? <HeatmapView modelId={model.id} texture={texture} /> : null}
    </section>
  );
}

function HeatmapView({ modelId, texture }: { modelId: string; texture: AreasTexture }) {
  const { t } = useTranslation('analytics');
  const format = useFormat();
  const problemText = useProblemText();
  const captionId = useId();
  const tableId = useId();
  const [all, setAll] = useState(false);
  const query = useGetModelSelectionHeatmap(modelId, { textureId: texture.id }, { query: { retry: false } });
  const data = query.data;
  const picture = useTexturePicture(modelId, texture.textureFileId, data !== undefined && data.cells.length > 0);

  if (!data)
    return query.isError ? (
      <Notification tone="danger" title={t('heatmap.error')}>
        {problemText(query.error)}
      </Notification>
    ) : (
      <Skeleton label={t('heatmap.loading')} rows={3} />
    );
  if (data.learnerCount === null)
    return (
      <Notification tone="info" title={t('heatmap.insufficient.title')}>
        {t('heatmap.insufficient.text')}
      </Notification>
    );
  // Only bands and the last day counted leave the server (daily cut-off, DEVCR-PV-9 MAJOR-1); noon UTC keeps the
  // calendar date in any zone.
  const count = (
    <>
      <p className={styles.count}>{t('heatmap.learners', { band: bandLabel(data.learnerCount) })}</p>
      <p className={styles.intro}>{t('heatmap.lastDay', { date: format.date(`${data.lastDay}T12:00:00Z`) })}</p>
    </>
  );
  if (data.cells.length === 0)
    return (
      <>
        {count}
        <p className={styles.intro}>{t('heatmap.noCells')}</p>
      </>
    );

  const ranks = data.cells.map((c) => bandRank(c.learners));
  const min = Math.min(...ranks);
  const max = Math.max(...ranks);
  const lowest = data.cells.find((c) => bandRank(c.learners) === min)!.learners;
  const highest = data.cells.find((c) => bandRank(c.learners) === max)!.learners;
  // The busiest 20 first; "show all" lists every cell of the layer, so the table is its full equivalent (WCAG 1.1.1).
  const rows = all ? data.cells : tableCells(data.cells);
  const more = data.cells.length > MAX_TABLE_CELLS;
  const areaIds = picture.pixels ? areaOfCells(picture.pixels, rows, texture.areas) : null;
  const areaName = (cell: HeatmapCell) => {
    const id = cell.areaId ?? areaIds?.get(cellKey(cell));
    if (id === undefined) return t('heatmap.areaUnknown');
    if (id === null) return t('heatmap.areaNone');
    return texture.areas.find((a) => a.areaId === id)?.name ?? t('heatmap.areaUnknown');
  };

  return (
    <>
      {count}
      <figure className={styles.figure}>
        <div className={styles.map}>
          {picture.url ? (
            <img src={picture.url} alt={t('heatmap.mapAlt', { name: texture.name })} className={styles.picture} />
          ) : (
            <div className={styles.picture} />
          )}
          <svg
            data-heatmap-layer
            aria-hidden="true"
            className={styles.layer}
            viewBox={`0 0 ${GRID} ${GRID}`}
            preserveAspectRatio="none"
            // The cell lines fall on fractional pixels; anti-aliased at 1x they blurred into colours below 3:1 (#387).
            shapeRendering="crispEdges"
          >
            {data.cells.map((cell) => {
              const at = cellRect(cell);
              return (
                <rect
                  key={cellKey(cell)}
                  data-cell={cellKey(cell)}
                  data-learners={bandLabel(cell.learners)}
                  x={at.x}
                  y={at.y}
                  width={1}
                  height={1}
                  className={styles.heat}
                  fillOpacity={cellOpacity(bandRank(cell.learners), min, max).toFixed(2)}
                  style={CELL_EDGE}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
            {/* The light lines after every cell, so no neighbour's dark edge covers them (#387). */}
            {data.cells.map((cell) => {
              const at = cellRect(cell);
              return (
                <rect
                  key={cellKey(cell)}
                  data-halo={cellKey(cell)}
                  x={at.x}
                  y={at.y}
                  width={1}
                  height={1}
                  fill="none"
                  style={CELL_HALO}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </svg>
        </div>
        <figcaption className={styles.legend}>
          <span className={styles.swatch} aria-hidden="true" />
          {t('heatmap.legend', { min: bandLabel(lowest), max: bandLabel(highest) })}
        </figcaption>
      </figure>
      {picture.failed ? <p className={styles.intro}>{t('heatmap.imageError')}</p> : null}
      <ScrollRegion className={styles.tableBox} aria-labelledby={captionId}>
        <table id={tableId} className={styles.table}>
          <caption id={captionId} className={styles.caption}>
            {t('heatmap.caption')}
          </caption>
          <thead>
            <tr>
              <th scope="col">{t('heatmap.position')}</th>
              <th scope="col">{t('heatmap.area')}</th>
              <th scope="col" className={styles.number}>
                {t('heatmap.students')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((cell) => (
              <tr key={cellKey(cell)}>
                <th scope="row">{t('heatmap.positionValue', cellPosition(cell))}</th>
                <td>{areaName(cell)}</td>
                <td className={styles.number}>{bandLabel(cell.learners)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      {more ? (
        <div className={styles.more}>
          {all ? null : (
            <p className={styles.intro}>
              {t('heatmap.shown', { shown: format.number(rows.length), total: format.number(data.cells.length) })}
            </p>
          )}
          <Button variant="secondary" aria-expanded={all} aria-controls={tableId} onPress={() => setAll((v) => !v)}>
            {t('heatmap.showAll', { total: format.number(data.cells.length) })}
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * The texture's picture as a `blob:` URL (downloadModelFile needs the token, an <img> cannot send it; the response is
 * `immutable`, so the viewer's earlier download is reused from the cache) and, where the browser can decode it, its
 * pixels at most DECODE_SIDE px for the cells' areas. Nothing is fetched until there is a cell to show.
 */
function useTexturePicture(modelId: string, fileId: string, wanted: boolean) {
  const [state, setState] = useState<{ key: string; url?: string; pixels?: RgbaImage; failed?: boolean }>({ key: '' });
  const key = `${modelId}/${fileId}`;
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    let url: string | undefined;
    void (async () => {
      try {
        const response = await authFetch(modelFileUrl(modelId, fileId), { signal: controller.signal });
        if (!response.ok) throw new Error(`texture ${response.status}`);
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : undefined;
        setState({ key, ...(url ? { url } : {}) });
        const pixels = await decode(blob);
        if (!controller.signal.aborted && pixels) setState({ key, ...(url ? { url } : {}), pixels });
      } catch {
        // No picture (no access, network, undecodable): the table holds; the areas stay "neurčeno".
        if (!controller.signal.aborted) setState({ key, failed: true });
      }
    })();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, modelId, fileId, wanted]);
  return state.key === key ? state : { key };
}

/** Decoded pixels of the picture, nearest-neighbour downscaled; null where the browser cannot (tests, old engines). */
async function decode(blob: Blob): Promise<RgbaImage | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, DECODE_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bitmap, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height);
  } finally {
    bitmap.close();
  }
}
