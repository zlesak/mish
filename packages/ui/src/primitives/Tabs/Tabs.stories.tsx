import type { Meta, StoryObj } from '@storybook/react';
import { Tab, TabList, TabPanel, Tabs } from './Tabs';

interface TabsStoryArgs {
  label: string;
  tabs: { id: string; label: string; content: string; isDisabled?: boolean }[];
  defaultSelectedKey?: string;
}

const meta = {
  title: 'Primitives/Tabs',
  args: {
    label: 'Části modelu',
    tabs: [
      { id: 'description', label: 'Popis', content: 'Stehenní kost (femur) je nejdelší kost lidského těla.' },
      { id: 'textures', label: 'Textury', content: 'Tři textury s anotací oblastí.' },
      { id: 'history', label: 'Historie změn', content: 'Upraveno 26. 11. 2026.' },
    ],
  },
  render: ({ label, tabs, defaultSelectedKey }) => (
    <Tabs defaultSelectedKey={defaultSelectedKey} disabledKeys={tabs.filter((t) => t.isDisabled).map((t) => t.id)}>
      <TabList aria-label={label}>
        {tabs.map((t) => (
          <Tab key={t.id} id={t.id}>
            {t.label}
          </Tab>
        ))}
      </TabList>
      {tabs.map((t) => (
        <TabPanel key={t.id} id={t.id}>
          {t.content}
        </TabPanel>
      ))}
    </Tabs>
  ),
} satisfies Meta<TabsStoryArgs>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const SecondSelected: Story = { args: { defaultSelectedKey: 'textures' } };
export const WithDisabled: Story = {
  args: {
    tabs: [
      { id: 'description', label: 'Popis', content: 'Stehenní kost (femur).' },
      { id: 'results', label: 'Výsledky (žádné)', content: '', isDisabled: true },
    ],
  },
};
