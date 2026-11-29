import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, spyOn, userEvent, within } from 'storybook/test';
import { pseudoProps } from '../../../.storybook/pseudo';
import { FileList, FileRow } from '../FileList/FileList';
import storyStyles from '../content.stories.module.css';
import { DropZone, FileGroup } from './DropZone';

// Board MNahrani "Soubory": one zone for everything, then the groups Model / Textury / Oblasti / Nezařazené, each
// with its own small zone.
const texts = {
  title: 'Přetáhněte sem všechny soubory najednou',
  description:
    'Model (.obj nebo .glb), textury (.jpg) i oblasti (.csv). Každý soubor se sám zařadí do správné skupiny níže; zařazení můžete opravit.',
  choose: 'Vybrat soubory',
  remove: 'Odebrat',
  groups: {
    model: {
      title: 'Model',
      hint: '.obj nebo .glb, právě jeden',
      status: 'Hotovo',
      file: 'femur.obj',
      size: '24,1 MB',
      clean: 'bez virů',
    },
    textures: {
      title: 'Textury',
      hint: '.jpg; první je hlavní, pořadí jde změnit',
      status: '2 textury',
      more: 'Přetáhněte další textury sem',
      add: 'Přidat texturu',
      file: 'femur.1001.jpg',
      size: '6,2 MB',
      checking: 'kontroluje se…',
    },
    areas: {
      title: 'Oblasti',
      hint: '.csv s barvou a názvem oblasti, jeden ke každé textuře',
      status: '1 ze 2 textur',
      missing: 'Textura „Úpony svalů“ zatím nemá oblasti',
      add: 'Přidat CSV',
    },
    unsorted: {
      title: 'Nezařazené',
      hint: 'soubory, které nejde použít',
      file: 'femur_cevy.png',
      size: '4,1 MB',
      error: 'Formát .png není podporovaný. Uložte texturu jako .jpg a přetáhněte ji znovu, nebo soubor odeberte.',
    },
  },
};
type Texts = typeof texts;

function UploadFiles({ texts: t }: { texts: Texts }) {
  const g = t.groups;
  const remove = (name: string) => (
    <button type="button" className={storyStyles.quiet} aria-label={`${t.remove} ${name}`}>
      {t.remove}
    </button>
  );
  return (
    <div className={storyStyles.stack}>
      <DropZone title={t.title} description={t.description} buttonLabel={t.choose} onFiles={() => {}} />
      <FileGroup title={g.model.title} hint={g.model.hint} status={{ tone: 'ok', label: g.model.status }}>
        <FileList>
          <FileRow
            name={g.model.file}
            typeLabel="OBJ"
            size={g.model.size}
            status="clean"
            statusLabel={g.model.clean}
            actions={remove(g.model.file)}
          />
        </FileList>
      </FileGroup>
      <FileGroup title={g.textures.title} hint={g.textures.hint} status={{ tone: 'ok', label: g.textures.status }}>
        <FileList>
          <FileRow
            name={g.textures.file}
            typeLabel="JPG"
            size={g.textures.size}
            status="checking"
            statusLabel={g.textures.checking}
            actions={remove(g.textures.file)}
          />
        </FileList>
        <DropZone
          compact
          description={g.textures.more}
          buttonLabel={g.textures.add}
          accept=".jpg,.jpeg"
          onFiles={() => {}}
        />
      </FileGroup>
      <FileGroup title={g.areas.title} hint={g.areas.hint} status={{ tone: 'todo', label: g.areas.status }}>
        <DropZone compact description={g.areas.missing} buttonLabel={g.areas.add} accept=".csv" onFiles={() => {}} />
      </FileGroup>
      <FileGroup id="nezarazene" title={g.unsorted.title} hint={g.unsorted.hint} invalid>
        <FileList>
          <FileRow
            name={g.unsorted.file}
            typeLabel="PNG"
            size={g.unsorted.size}
            error={g.unsorted.error}
            actions={remove(g.unsorted.file)}
          />
        </FileList>
      </FileGroup>
    </div>
  );
}

const meta = {
  title: 'Patterns/DropZone',
  component: DropZone,
  args: { title: texts.title, description: texts.description, buttonLabel: texts.choose, onFiles: () => {} },
} satisfies Meta<typeof DropZone>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Compact: Story = {
  args: {
    title: undefined,
    compact: true,
    description: texts.groups.textures.more,
    buttonLabel: texts.groups.textures.add,
  },
};
export const Disabled: Story = { args: { isDisabled: true } };

type FormStory = StoryObj<{ texts: Texts }>;
/** The whole "Soubory" section of the upload form (board MNahrani, state with an unusable file). */
export const UploadForm: FormStory = { args: { texts }, render: (args) => <UploadFiles {...args} /> };
export const UploadFormMobile320: FormStory = { ...UploadForm, tags: ['viewport-320'] };
export const UploadFormPseudoLocale: FormStory = {
  args: { texts: pseudoProps(texts) },
  render: (args) => <UploadFiles {...args} />,
  globals: { locale: 'pseudo' },
};

/** Keyboard alternative to dragging (WCAG 2.1.1, 2.5.7): Tab to the button, Enter opens the browser's file chooser. */
export const Keyboard: Story = {
  tags: ['skip-visual'],
  args: { onFiles: fn() },
  play: async ({ canvasElement }) => {
    const input = canvasElement.querySelector<HTMLInputElement>('input[type=file]')!;
    // The real chooser is a browser window; the test only checks that the input is asked to open it.
    const click = spyOn(input, 'click').mockImplementation(() => {});
    await userEvent.tab();
    await expect(within(canvasElement).getByRole('button', { name: texts.choose })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(click).toHaveBeenCalledOnce();
    click.mockRestore();
  },
};
