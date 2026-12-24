import type { Meta, StoryObj } from '@storybook/react';
import { Button } from '../../primitives/Button/Button';
import { Notification } from '../../primitives/Notification/Notification';
import { StatusBadge } from '../../primitives/StatusBadge/StatusBadge';
import { SaveBar } from './SaveBar';

// The bar of the quiz editor, at rest and with the reasons why it cannot save.
const text = {
  cancel: 'Zrušit',
  status: 'Koncept',
  editing: 'Upravujete kvíz',
  dirty: '· neuložené změny',
  draft: 'Uložit jako koncept',
  publish: 'Uložit a publikovat',
  saving: 'Ukládám…',
  blocked: 'Kvíz nejde uložit',
  name: 'Vyplňte název kvízu.',
  description: 'Vyplňte popis kvízu.',
  fix: 'Opravte označené položky v kontrole a zkuste to znovu.',
  course: 'Uložit kurz',
};
const cancel = {
  id: 'cancel',
  label: text.cancel,
  onAction: () => undefined,
  control: <Button variant="quiet">{text.cancel}</Button>,
};
const state = (
  <>
    <StatusBadge tone="neutral" label={text.status} />
    <span>{text.editing}</span>
    <span>{text.dirty}</span>
  </>
);
const buttons = (
  <>
    <Button variant="secondary">{text.draft}</Button>
    <Button>{text.publish}</Button>
  </>
);

const meta = {
  title: 'Patterns/SaveBar',
  component: SaveBar,
  args: { label: 'Akce kvízu', status: state, summary: '3 otázky · 5 bodů', more: [cancel], children: buttons },
} satisfies Meta<typeof SaveBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Blocked: Story = {
  args: {
    notices: (
      <Notification tone="danger" title={text.blocked} live="off">
        <ul>
          <li>
            <a href="#name">{text.name}</a>
          </li>
          <li>
            <a href="#description">{text.description}</a>
          </li>
        </ul>
        {text.fix}
      </Notification>
    ),
  },
};
export const Saving: Story = {
  args: {
    children: (
      <>
        <Button variant="secondary" isDisabled>
          {text.draft}
        </Button>
        <Button isPending pendingLabel={text.saving}>
          {text.publish}
        </Button>
      </>
    ),
  },
};
export const ButtonsOnly: Story = {
  args: { status: undefined, summary: undefined, children: <Button>{text.course}</Button> },
};
export const Mobile320: Story = { tags: ['viewport-320'] };
export const BlockedMobile320: Story = { ...Blocked, tags: ['viewport-320'] };
