import type { Meta, StoryObj } from '@storybook/react';
import { CheckPanel, type CheckItem } from './CheckPanel';

// Board MNahrani "Kontrola" in both states (only warnings / an error blocks saving).
const severityLabels = { error: 'Chyba:', warning: 'Upozornění:', ok: 'V pořádku:' };
const plural = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
const summary = ({ errors, warnings }: { errors: number; warnings: number }) =>
  [
    errors ? `${errors} ${plural(errors, 'chyba brání', 'chyby brání', 'chyb brání')} uložení` : 'Bez chyb',
    warnings ? `${warnings} ${plural(warnings, 'upozornění', 'upozornění', 'upozornění')}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

const warnings: CheckItem[] = [
  {
    id: 'colors',
    severity: 'warning',
    text: 'Povrch kosti: 2 barvy v textuře nemají v CSV název. Ukáže je náhled dole.',
  },
  {
    id: 'csv',
    severity: 'warning',
    text: 'Úpony svalů: chybí CSV, oblasti v ní nepůjdou vybrat ani použít v kvízu.',
    link: { label: 'Přidat CSV', href: '#oblasti' },
  },
  { id: 'model', severity: 'ok', text: 'Model rozpoznán: .obj s 2 texturami' },
];
const errors: CheckItem[] = [
  {
    id: 'png',
    severity: 'error',
    text: 'Brání nahrání: femur_cevy.png nejde použít.',
    link: { label: 'Přejít na soubor', href: '#nezarazene' },
  },
  { id: 'uploading', severity: 'error', text: 'Brání nahrání: textura femur_upony.jpg se ještě nahrává.' },
];

const meta = {
  title: 'Patterns/CheckPanel',
  component: CheckPanel,
  args: {
    title: 'Kontrola',
    remaining: 'Před uložením zbývá:',
    listLabel: 'Celý seznam',
    severityLabels,
    summary,
    items: warnings,
    hint: 'Upozornění nebrání uložení. Při publikování se na ně ještě zeptáme.',
  },
} satisfies Meta<typeof CheckPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WarningsOnly: Story = {};
export const WithErrors: Story = {
  args: {
    items: [...warnings, ...errors],
    hint: 'Dokud jsou tu chyby, model nejde uložit ani publikovat. Upozornění nebrání; před publikováním se na ně ještě zeptáme.',
  },
};
export const Unfilled: Story = {
  args: {
    items: [
      { id: 'name', severity: 'error', text: 'Vyplňte název modelu.', todo: 'název', link: { label: 'název' } },
      { id: 'file', severity: 'error', text: 'Chybí soubor modelu.', todo: 'soubor modelu', link: { label: 'soubor' } },
    ],
    hint: undefined,
  },
};
export const AllPassed: Story = { args: { items: [warnings[2]!], hint: undefined } };
export const WithErrorsMobile320: Story = { ...WithErrors, tags: ['viewport-320'] };
