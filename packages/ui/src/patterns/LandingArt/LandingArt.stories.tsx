import type { Meta, StoryObj } from '@storybook/react';
import { FacultyLogos, HeroArt } from './LandingArt';

// The pictures are the shell's (apps/shell/public/img), served at /img by staticDirs in .storybook/main.ts. The visual
// tests render every story in light and dark: the faculty logos must show the white variants in dark, the hero is decoration from tokens.
const meta = {
  title: 'Patterns/LandingArt',
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const texts = { newWindow: '(otevře se v novém okně)' };

const faculties = [
  {
    id: 'fim-uhk',
    name: 'Fakulta informatiky a managementu Univerzity Hradec Králové',
    href: 'https://www.uhk.cz/cs/fakulta-informatiky-a-managementu',
  },
  { id: 'lfhk', name: 'Lékařská fakulta v Hradci Králové Univerzity Karlovy', href: 'https://www.lfhk.cuni.cz/' },
] as const;

export const Hero: Story = {
  render: () => (
    <div style={{ maxInlineSize: '34rem' }}>
      <HeroArt />
    </div>
  ),
};

export const Hero320: Story = { ...Hero, tags: ['viewport-320'] };

export const Faculties: Story = {
  render: () => <FacultyLogos faculties={faculties} newWindow={texts.newWindow} />,
};

export const Faculties320: Story = { ...Faculties, tags: ['viewport-320'] };

/** The hero and the logos on the tinted surface of the cooperation block, as on the landing page. */
export const OnTintedSurface: Story = {
  render: () => (
    <div
      style={{
        padding: 'var(--mish-space-8)',
        background: 'var(--mish-color-surface-tint)',
        borderRadius: 'var(--mish-radius-lg)',
      }}
    >
      <FacultyLogos faculties={faculties} newWindow={texts.newWindow} />
    </div>
  ),
};
