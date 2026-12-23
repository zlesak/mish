import type { Meta, StoryObj } from '@storybook/react';
import { Button } from '../Button/Button';
import { Dialog, DialogTrigger, type DialogProps } from './Dialog';

type DialogStoryArgs = Omit<DialogProps, 'actions'> & { cancelLabel: string; confirmLabel: string };

const meta = {
  title: 'Primitives/Dialog',
  args: {
    title: 'Upravit kapitolu',
    closeLabel: 'Zavřít',
    children: 'Změny se projeví po uložení.',
    cancelLabel: 'Zrušit',
    confirmLabel: 'Uložit',
    isOpen: true,
  },
  render: ({ cancelLabel, confirmLabel, role, ...args }) => (
    <Dialog
      {...args}
      role={role}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {cancelLabel}
          </Button>
          <Button variant={role === 'alertdialog' ? 'accent' : 'primary'} onPress={close}>
            {confirmLabel}
          </Button>
        </>
      )}
    />
  ),
} satisfies Meta<DialogStoryArgs>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {};
export const AlertDialog: Story = {
  args: {
    role: 'alertdialog',
    title: 'Smazat model?',
    children: 'Model „Femur“ a jeho textury se smažou. Tuto akci nelze vrátit.',
    confirmLabel: 'Smazat model',
  },
};
export const WithTrigger: Story = {
  args: { isOpen: undefined },
  render: ({ cancelLabel: _cancel, confirmLabel, ...args }) => (
    <DialogTrigger>
      <Button variant="secondary">{confirmLabel}</Button>
      <Dialog {...args} />
    </DialogTrigger>
  ),
};
const MODULES = ['Přehled', 'Kapitoly'];

/** #655: placed at the bottom edge, the sheet of the header's phone menu (its rows are the app's). */
export const Sheet: Story = {
  args: {
    placement: 'sheet',
    title: 'Alice Nováková',
    children: (
      <ul>
        {MODULES.map((name) => (
          <li key={name}>
            <a href="#modules">{name}</a>
          </li>
        ))}
      </ul>
    ),
  },
  render: ({ cancelLabel: _cancel, confirmLabel: _confirm, ...args }) => <Dialog {...args} />,
  tags: ['viewport-320'],
};
