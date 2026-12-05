import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { ReactNode } from 'react';
import { StageCallout, type StageCalloutProps } from './StageCallout';

// #302: the callout of a point on a model, as the landing page's stage and the viewer's area callouts draw it. On the
// stage background (a dark panel; the stage tokens are the same in light and dark, so the visual tests in both modes
// show the chip's contrast does not depend on the mode). The host positions the root; here it is a point in a panel.
const texts = {
  upRight: 'Nahoře vpravo',
  upLeft: 'Nahoře vlevo',
  downRight: 'Dole vpravo',
  downLeft: 'Dole vlevo',
  selected: 'Vybraná oblast',
  other: 'Další oblast',
  clickable: 'Klikací oblast',
  hidden: 'Skrytá oblast',
  long: 'Dlouhý název oblasti',
  short: 'Krátký',
};

const meta = {
  title: 'Patterns/StageCallout',
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** A dark stage panel (a container, so the phone sizes apply when it is narrow) with callouts at given spots. */
function Stage({ children, width = '36rem' }: { children: ReactNode; width?: string }) {
  return (
    <div
      style={{
        position: 'relative',
        containerType: 'inline-size',
        inlineSize: width,
        maxInlineSize: '100%',
        blockSize: '15rem',
        background: 'var(--mish-color-stage)',
        borderRadius: 'var(--mish-radius-lg)',
      }}
    >
      {children}
    </div>
  );
}

const at = (left: string, top: string) => ({ left, top, '--callout-dot': 'var(--mish-color-stage-accent)' }) as never;

function Callout(props: Omit<StageCalloutProps, 'style'> & { left: string; top: string }) {
  const { left, top, ...rest } = props;
  return <StageCallout visible style={at(left, top)} {...rest} />;
}

/** Both sides and both lifts: the chip is above or below the point, to the right or to the left of the line. */
export const SidesAndLifts: Story = {
  render: () => (
    <Stage>
      <Callout left="25%" top="40%" text={texts.upRight} side="right" lift="up" />
      <Callout left="75%" top="40%" text={texts.upLeft} side="left" lift="up" />
      <Callout left="25%" top="62%" text={texts.downRight} side="right" lift="down" />
      <Callout left="75%" top="62%" text={texts.downLeft} side="left" lift="down" />
    </Stage>
  ),
};

export const Selected: Story = {
  render: () => (
    <Stage>
      <Callout left="30%" top="65%" text={texts.selected} side="right" lift="up" selected />
      <Callout left="70%" top="65%" text={texts.other} side="left" lift="up" />
    </Stage>
  ),
};

const onClick = fn();

/** The viewer's chips take a click (select the area); the stage's take none. */
export const Clickable: Story = {
  render: () => (
    <Stage>
      <Callout left="30%" top="65%" text={texts.clickable} side="right" lift="up" interactive onClick={onClick} />
    </Stage>
  ),
  play: async ({ canvasElement }) => {
    onClick.mockClear();
    await userEvent.click(within(canvasElement).getByText(texts.clickable));
    await expect(onClick).toHaveBeenCalledTimes(1);
  },
};

export const Hidden: Story = {
  render: () => (
    <Stage>
      <StageCallout text={texts.hidden} side="right" lift="up" style={at('50%', '60%')} />
    </Stage>
  ),
  play: async ({ canvasElement }) => {
    const callout = within(canvasElement).getByText(texts.hidden).parentElement!;
    await expect(callout).toHaveAttribute('data-visible', 'false');
  },
};

/** A phone: the stage is narrower than 30 rem, so the line, chip and point shrink; the longest name still fits. */
export const Narrow320: Story = {
  tags: ['viewport-320'],
  render: () => (
    <Stage width="100%">
      <Callout left="30%" top="62%" text={texts.long} side="right" lift="up" />
      <Callout left="70%" top="20%" text={texts.short} side="left" lift="down" />
    </Stage>
  ),
};
