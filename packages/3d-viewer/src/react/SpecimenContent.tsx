import { useTranslation } from '@mish/i18n';
import { AreaList, type AreaListProps } from './AreaList';
import { TextureList, type TextureChoice } from './TextureList';
import styles from './SpecimenPanel.module.css';

export interface SpecimenContentProps {
  /** The texture field, for a host with a texture switch. */
  texture?: {
    choices: readonly TextureChoice[];
    activeId: string | null;
    onSelect: (id: string | null) => void;
    /** The selection is drawn on the main texture while another one is chosen: that one's name. */
    selectionReturnsTo: string | null;
  };
  /** The list of areas of the shown texture; absent = the host has its own control (a quiz). */
  areas?: AreaListProps;
  /** The model has named areas, but the shown texture none (the main texture of a model's page). */
  noNamedAreas?: boolean;
}

/** The texture field. */
export function TextureContent({ texture }: Pick<SpecimenContentProps, 'texture'>) {
  const { t } = useTranslation('viewer');
  if (!texture) return null;
  return (
    <div className={styles.texture}>
      <TextureList textures={texture.choices} activeTextureId={texture.activeId} onSelect={texture.onSelect} />
      {texture.selectionReturnsTo ? (
        <p className={styles.note}>{t('panel.selectionOnMain', { name: texture.selectionReturnsTo })}</p>
      ) : null}
    </div>
  );
}

/** The list of areas, or the sentence that the shown texture has none. */
export function AreasContent({ areas, noNamedAreas }: Pick<SpecimenContentProps, 'areas' | 'noNamedAreas'>) {
  const { t } = useTranslation('viewer');
  if (noNamedAreas) return <p className={styles.note}>{t('panel.noNamedAreas')}</p>;
  return areas ? <AreaList {...areas} /> : null;
}
