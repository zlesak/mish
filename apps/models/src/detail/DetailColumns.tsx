// The layout of a model's detail (#613): from 64rem a panel with everything about the model beside the scene, of the
// width the person gives it and foldable to the left (SidePanelEdge); narrower the scene on top and the description under it. The DOM order is the visual one (Tab, screen
// readers), and the two are keyed, so a change of the layout moves them and the scene is not made again. Without a
// model to show, or without WebGL 2, one column.
import { useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { hasNoWebGL2, looseSceneRule, revealUnderScene, useWideColumns } from '@mish/remote-kit/scene-layout';
import { SidePanelEdge } from '@mish/remote-kit/side-panel';
import styles from './DetailColumns.module.css';

export function DetailColumns({
  head,
  scene,
  children,
}: {
  /** The h1 with what stands around it; the h1 is its direct child. It is all that stays of a collapsed column. */
  head: ReactNode;
  /** The model; `null` = there is none to show. Without WebGL 2 it stands in the one column, under the head. */
  scene: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation('models');
  const rootRef = useRef<HTMLDivElement>(null);
  // The edge of the panel is the wide layout's only: the keyboard goes from it to the heading.
  const wide = useWideColumns(rootRef, (lost) =>
    lost.closest('[data-side-panel-edge]') ? rootRef.current?.querySelector('h1') : null,
  );
  const [plain] = useState(hasNoWebGL2);
  const columns = scene !== null && !plain;
  // The collapsed column is not remembered, and it opens with the layout that has no button for it.
  const [pressed, setPressed] = useState(false);
  if (pressed && !wide) setPressed(false);
  const collapsed = columns && wide && pressed;

  // Whether the narrow scene sticks: looseSceneRule. Its height keeps what gets the keyboard clear of it. Nothing is
  // written in the report of an observer (a "ResizeObserver loop").
  const probeRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const stage = root?.querySelector<HTMLElement>(`:scope > .${styles.stage}`);
    if (!root || !stage) return undefined;
    const isLoose = looseSceneRule();
    let frame = 0;
    const measure = () => {
      const loose = isLoose();
      root.toggleAttribute('data-loose', loose);
      root.style.setProperty('--detail-scene', `${loose ? 0 : stage.getBoundingClientRect().height}px`);
    };
    measure();
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    observer?.observe(stage);
    // A change of the text size does not always change the scene's height; a box of one root em says it.
    if (probeRef.current) observer?.observe(probeRef.current);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [columns]);

  const stage =
    scene === null ? null : (
      <section
        key="scene"
        className={styles.stage}
        aria-label={t('detail.scene')}
        data-viewer-fill={plain ? undefined : ''}
      >
        {scene}
      </section>
    );

  const info = (
    <div
      key="info"
      className={styles.info}
      data-page-column={columns ? undefined : ''}
      onFocus={(event: FocusEvent) => {
        if (!wide) revealUnderScene(event, rootRef.current?.querySelector<HTMLElement>(`:scope > .${styles.stage}`));
      }}
    >
      <div className={styles.head}>{head}</div>
      {columns ? null : stage}
      {children}
    </div>
  );

  return (
    <div
      ref={rootRef}
      className={styles.layout}
      data-plain={columns ? undefined : ''}
      data-collapsed={collapsed ? '' : undefined}
    >
      {/* One flat list, so no column mounts again when the scene comes or the layout changes. */}
      {[
        <span key="probe" ref={probeRef} className={styles.textProbe} aria-hidden="true" />,
        ...(!columns
          ? [info]
          : wide
            ? [
                info,
                <SidePanelEdge
                  key="edge"
                  folded={collapsed}
                  onFold={setPressed}
                  labels={{
                    width: t('common:sidePanel.width'),
                    value: (percent) => t('common:sidePanel.value', { percent }),
                    fold: t('detail.info.hide'),
                    unfold: t('detail.info.show'),
                  }}
                />,
                stage,
              ]
            : [stage, info]),
      ]}
    </div>
  );
}
