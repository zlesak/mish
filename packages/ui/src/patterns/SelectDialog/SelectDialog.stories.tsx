import type { Meta, StoryObj } from '@storybook/react';
import { SelectDialog } from './SelectDialog';

// Board KStavy "Výběr modelu".
const uploadModel = 'Nahrát model';
const meta = {
  title: 'Patterns/SelectDialog',
  component: SelectDialog,
  args: {
    title: 'Vybrat model pro „Distální konec“',
    closeLabel: 'Zavřít',
    searchLabel: 'Hledat model',
    listLabel: 'Modely',
    cancelLabel: 'Zrušit',
    confirmLabel: 'Vybrat',
    resultCount: (n: number) => `Nalezeno modelů: ${n}`,
    empty: { title: 'Žádný publikovaný model', description: 'Nahrajte model a publikujte ho; pak ho tu najdete.' },
    hint: 'Koncepty modelů se nenabízejí.',
    items: [
      { id: 'femur', label: 'Stehenní kost', secondary: 'Femur' },
      { id: 'tibia', label: 'Kost holenní', secondary: 'Tibia' },
      { id: 'pelvis', label: 'Pánevní kost', secondary: 'Os coxae' },
    ],
    selectedId: 'femur',
    onSelect: () => {},
    isOpen: true,
  },
} satisfies Meta<typeof SelectDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {};
export const NothingToChoose: Story = {
  args: {
    items: [],
    selectedId: undefined,
    empty: {
      title: 'Žádný publikovaný model',
      description: 'Nahrajte model a publikujte ho; pak ho tu najdete.',
      action: <a href="#models-new">{uploadModel}</a>,
    },
  },
};
export const OpenMobile320: Story = { tags: ['viewport-320'] };
