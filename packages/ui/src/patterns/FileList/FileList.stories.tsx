import type { Meta, StoryObj } from '@storybook/react';
import { pseudoProps } from '../../../.storybook/pseudo';
import storyStyles from '../content.stories.module.css';
import { FileList, FileRow } from './FileList';

// Board MAntivir "Stavy souboru v seznamu" plus uploading and the checks right after dropping (MStavy2).
const texts = {
  list: 'Soubory modelu',
  remove: 'Odebrat',
  retry: 'Zkusit znovu',
  byExtension: 'Zařazeno podle přípony',
  textureName: 'Název textury femur_upony.jpg pro studenty',
  textureValue: 'Úpony svalů',
  rows: {
    clean: { name: 'femur.obj', size: '24,1 MB', status: 'bez virů' },
    checking: { name: 'femur.1001.jpg', size: '6,2 MB', meta: 'hlavní textura', status: 'kontroluje se…' },
    uploading: {
      name: 'femur_upony.jpg',
      size: '5,8 MB',
      status: 'nahrávám 62 %',
      progress: 'Nahrávání femur_upony.jpg',
      announcement: 'femur_upony.jpg: nahráno',
    },
    blocked: {
      name: 'textury_navic.zip',
      size: '12 MB',
      status: 'zablokován',
      error: 'Soubor obsahuje škodlivý kód a byl zablokován. Nahrajte jinou verzi; správce o tom dostal záznam.',
    },
    unverified: { name: 'femur_oblasti.csv', size: '2 kB', status: 'zatím neověřeno' },
    tooBig: {
      name: 'pelvis.obj',
      size: '412 MB',
      error: 'Soubor má 412 MB, limit je 150 MB. Zmenšete počet polygonů nebo použijte .glb s kompresí.',
    },
  },
};

type Texts = typeof texts;

function Files({ texts: t, compact = false }: { texts: Texts; compact?: boolean }) {
  const r = t.rows;
  const remove = (name: string) => (
    <button type="button" className={storyStyles.quiet} aria-label={`${t.remove} ${name}`}>
      {t.remove}
    </button>
  );
  return (
    <FileList label={t.list} compact={compact}>
      <FileRow
        name={r.clean.name}
        typeLabel="OBJ"
        size={r.clean.size}
        status="clean"
        statusLabel={r.clean.status}
        detail={<span className={storyStyles.autotag}>{t.byExtension}</span>}
        actions={remove(r.clean.name)}
      />
      <FileRow
        name={r.checking.name}
        typeLabel="JPG"
        size={r.checking.size}
        meta={r.checking.meta}
        status="checking"
        statusLabel={r.checking.status}
        actions={remove(r.checking.name)}
      />
      <FileRow
        name={r.uploading.name}
        typeLabel="JPG"
        size={r.uploading.size}
        status="uploading"
        statusLabel={r.uploading.status}
        progress={{
          label: r.uploading.progress,
          value: 62,
          announcement: (p) => `${r.uploading.announcement} ${p} %`,
        }}
        detail={<input className={storyStyles.input} defaultValue={t.textureValue} aria-label={t.textureName} />}
        actions={remove(r.uploading.name)}
      />
      <FileRow
        name={r.blocked.name}
        typeLabel="ZIP"
        size={r.blocked.size}
        status="blocked"
        statusLabel={r.blocked.status}
        error={r.blocked.error}
        actions={remove(r.blocked.name)}
      />
      <FileRow
        name={r.unverified.name}
        typeLabel="CSV"
        size={r.unverified.size}
        status="unverified"
        statusLabel={r.unverified.status}
        actions={
          <button type="button" className={storyStyles.quiet} aria-label={`${t.retry} ${r.unverified.name}`}>
            {t.retry}
          </button>
        }
      />
      <FileRow
        name={r.tooBig.name}
        typeLabel="OBJ"
        size={r.tooBig.size}
        error={r.tooBig.error}
        actions={remove(r.tooBig.name)}
      />
    </FileList>
  );
}

const meta = {
  title: 'Patterns/FileList',
  args: { texts, compact: false },
  render: (args) => <Files {...args} />,
} satisfies Meta<{ texts: Texts; compact?: boolean }>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AllStates: Story = {};
export const Compact: Story = { args: { compact: true } };
export const Mobile320: Story = { tags: ['viewport-320'] };
/** Pseudo-locale (FE-06): every text comes from props. */
export const PseudoLocale: Story = { args: { texts: pseudoProps(texts) }, globals: { locale: 'pseudo' } };
