import type { Meta, StoryObj } from '@storybook/react';
import { Camera, Ellipsis } from 'lucide-react';
import type { CSSProperties } from 'react';
import { Button } from './Button';
import { linkButtonClass } from './linkButtonClass';

const meta = {
  title: 'Primitives/Button',
  component: Button,
  args: { children: 'Uložit kapitolu', variant: 'primary' },
} satisfies Meta<typeof Button>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};
export const Accent: Story = { args: { variant: 'accent', children: 'Spustit kvíz' } };
export const Secondary: Story = { args: { variant: 'secondary', children: 'Zrušit' } };
export const Quiet: Story = { args: { variant: 'quiet', children: 'Zobrazit více' } };
export const Disabled: Story = { args: { isDisabled: true } };
export const Pending: Story = { args: { isPending: true, pendingLabel: 'Ukládání' } };
export const LongLabel: Story = {
  args: { children: 'Uložit kapitolu a pokračovat na další podkapitolu s velmi dlouhým názvem' },
};

const text = {
  options: 'Možnosti',
  publish: 'Publikovat',
  saveDraft: 'Uložit koncept',
  changeShot: 'Změnit záběr',
  revert: 'Vrátit',
  newChapter: 'Nová kapitola',
  startQuiz: 'Spustit kvíz',
  edit: 'Upravit',
  back: 'Zpět na výpis',
};
const icon = <Ellipsis aria-hidden="true" size={20} />;
const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--mish-space-2)' };
/** The sizes a finger gets (`any-pointer: coarse`), shown also with a mouse. */
const touch = {
  '--mish-size-control': 'var(--mish-size-target-min)',
  '--mish-size-control-quiet': 'var(--mish-size-target-min)',
} as CSSProperties;

export const Icon: Story = { args: { variant: 'icon', children: icon, 'aria-label': 'Možnosti' } };
export const Scale: Story = {
  render: () => (
    <div style={row}>
      <Button>{text.publish}</Button>
      <Button variant="secondary">{text.saveDraft}</Button>
      <Button variant="quiet">
        <Camera aria-hidden="true" size={16} />
        {text.changeShot}
      </Button>
      <Button variant="quiet" isDisabled>
        {text.revert}
      </Button>
      <Button variant="icon" aria-label={text.options}>
        {icon}
      </Button>
    </div>
  ),
};
export const Touch: Story = {
  render: (args, context) => <div style={touch}>{Scale.render?.(args, context)}</div>,
};
/** Links that look like buttons: they lead somewhere, so they stay links. */
export const Links: Story = {
  render: () => (
    <div style={row}>
      <a className={linkButtonClass('primary')} href="#nova">
        {text.newChapter}
      </a>
      <a className={linkButtonClass('accent')} href="#kviz">
        {text.startQuiz}
      </a>
      <a className={linkButtonClass('secondary')} href="#upravit">
        {text.edit}
      </a>
      <a className={linkButtonClass('quiet')} href="#vypis">
        {text.back}
      </a>
    </div>
  ),
};
export const LongGermanWords: Story = {
  tags: ['viewport-320'],
  args: { children: 'Lehrveranstaltungsunterlagenverzeichnisaktualisierung speichern' },
};
