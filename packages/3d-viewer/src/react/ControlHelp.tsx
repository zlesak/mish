import { useTranslation } from '@mish/i18n';
import { SHORTCUT_LABELS, type ShortcutCommand, type ViewPreset } from '../scene/CameraActions';
import { CUBE_VIEWS, validOrientation, type ViewOrientation } from './cubeGeometry';
import { NO_KEYBOARD, useMediaQuery } from './useMediaQuery';
import { useViewNames } from './viewNames';
import styles from './ControlHelp.module.css';

export interface ControlHelpProps {
  /** Area callouts are offered (never in a quiz): only then L is a key of the viewer. */
  callouts: boolean;
  /** The model's orientation: with it the views have names and the cube is offered (#1001). */
  orientation?: ViewOrientation | undefined;
}

/** Keys of one row: the viewer's shortcuts (their labels come from the keymap), or the view cube's own keys. */
interface Row {
  action: string;
  touch?: string;
  mouse?: string;
  commands?: readonly ShortcutCommand[];
  keys?: readonly string[];
}

/** Without a keyboard: no row, and no group, that has nothing but keys to say. */
const withoutKeys = (groups: { title: string; rows: Row[] }[]) =>
  groups
    .map(({ title, rows }) => ({ title, rows: rows.filter((row) => row.touch || row.mouse) }))
    .filter((group) => group.rows.length > 0);

/** One key cap per key of "Shift + ↑". */
const caps = (label: string) =>
  label.split(' + ').map((key, index) => (
    <span key={key}>
      {index ? ' + ' : null}
      <kbd className={styles.key}>{key}</kbd>
    </span>
  ));

/**
 * The control help (#857): one line for each action – what it does, and how by touch, by mouse and by keys – in groups.
 * On a touch screen the touch comes first.
 */
export function ControlHelp({ callouts, orientation }: ControlHelpProps) {
  const { t } = useTranslation('viewer');
  const touchFirst = useMediaQuery('(pointer: coarse)');
  const noKeyboard = useMediaQuery(NO_KEYBOARD);

  const named = validOrientation(orientation) ? orientation : undefined;
  const { latinName, fromName } = useViewNames(named);
  const view = (preset: ViewPreset): Row => {
    const side = CUBE_VIEWS.find(({ id }) => id === preset)!;
    return {
      action: t('controls.viewNamed', { from: fromName(side), latin: latinName(side).toLowerCase() }),
      commands: [`view:${preset}`],
    };
  };
  const groups: { title: string; rows: Row[] }[] = [
    {
      title: t('help.turning'),
      rows: [
        {
          action: t('help.turn'),
          touch: t('help.oneFinger'),
          mouse: t('help.leftDrag'),
          commands: ['rotateLeft', 'rotateRight', 'rotateUp', 'rotateDown'],
        },
      ],
    },
    {
      title: t('help.moving'),
      rows: [
        {
          action: t('help.move'),
          touch: t('help.twoFingers'),
          mouse: t('help.rightDrag'),
          commands: ['panLeft', 'panRight', 'panUp', 'panDown'],
        },
      ],
    },
    {
      title: t('help.zooming'),
      rows: [
        { action: t('controls.zoomIn'), touch: t('help.spread'), mouse: t('help.wheelUp'), commands: ['zoomIn'] },
        { action: t('controls.zoomOut'), touch: t('help.pinch'), mouse: t('help.wheelDown'), commands: ['zoomOut'] },
      ],
    },
    {
      title: t('help.views'),
      rows: [
        { action: t('controls.reset'), commands: ['reset'] },
        ...(named ? (['+z', '+x', '+y', '-z', '-x', '-y'] as const).map(view) : []),
      ],
    },
    {
      title: callouts ? t('help.areasAndLabels') : t('help.areas'),
      rows: [
        { action: t('help.selectArea'), touch: t('help.tap'), mouse: t('help.click') },
        { action: t('controls.focusArea'), commands: ['focusArea'] },
        ...(callouts ? [{ action: t('callouts.toggle'), commands: ['callouts' as const] }] : []),
      ],
    },
    { title: t('controls.fullscreen'), rows: [{ action: t('help.fullscreen'), commands: ['fullscreen'] }] },
    ...(named
      ? [
          {
            title: t('help.cube'),
            rows: [
              {
                action: t('help.cubePick'),
                touch: t('help.tapCube'),
                mouse: t('help.clickCube'),
                keys: ['Enter', t('help.space')],
              },
              { action: t('help.cubeEnter'), keys: ['Tab'] },
              { action: t('help.cubeAxis', { axis: 'X' }), keys: ['←', '→'] },
              { action: t('help.cubeAxis', { axis: 'Y' }), keys: ['↑', '↓'] },
              { action: t('help.cubeAxis', { axis: 'Z' }), keys: ['PageUp', 'PageDown'] },
            ],
          },
        ]
      : []),
  ];

  const ways = (row: Row) => {
    const touch = row.touch ? (
      <span key="touch" className={styles.way}>
        {t('help.byTouch', { how: row.touch })}
      </span>
    ) : null;
    const mouse = row.mouse ? (
      <span key="mouse" className={styles.way}>
        {t('help.byMouse', { how: row.mouse })}
      </span>
    ) : null;
    const labels = row.commands?.map((command) => ({ id: command, label: SHORTCUT_LABELS[command] }));
    const keys = labels ?? row.keys?.map((label) => ({ id: label, label }));
    const byKeys =
      keys && !noKeyboard ? (
        <span key="keys" className={styles.way}>
          {t('help.byKeys')}{' '}
          {keys.map(({ id, label }) => (
            <span key={id} className={styles.combo} data-command={row.commands ? id : undefined}>
              {caps(label)}
            </span>
          ))}
        </span>
      ) : null;
    return touchFirst ? [touch, mouse, byKeys] : [byKeys, mouse, touch];
  };

  return (
    <div data-control-help="">
      {(noKeyboard ? withoutKeys(groups) : groups).map((group) => (
        <section key={group.title}>
          <h3 className={styles.title}>{group.title}</h3>
          <dl className={styles.list}>
            {group.rows.map((row) => (
              <div key={row.action} className={styles.row}>
                <dt className={styles.action}>{row.action}</dt>
                <dd className={styles.how}>{ways(row)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
