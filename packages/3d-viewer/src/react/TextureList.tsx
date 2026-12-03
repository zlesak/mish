import { useTranslation } from '@mish/i18n';
import { SearchCombobox } from './SearchCombobox';

/** One texture the user can switch to: the main one (`id: null`) or an other texture (its viewer id). */
export interface TextureChoice {
  id: string | null;
  label: string;
}

export interface TextureListProps {
  textures: readonly TextureChoice[];
  /** The shown texture (`null` = the main one). */
  activeTextureId: string | null;
  onSelect: (id: string | null) => void;
}

const textureKey = (texture: TextureChoice) => (texture.id === null ? 'main' : `texture:${texture.id}`);
const textureName = (texture: TextureChoice) => texture.label;

/**
 * The texture switch of the viewer (VUI): the same combobox as the areas (#243), without the clear button – a texture
 * is always shown. Only with more than one texture to choose from.
 */
export function TextureList({ textures, activeTextureId, onSelect }: TextureListProps) {
  const { t } = useTranslation('viewer');
  if (textures.length < 2) return null;
  const selected = textures.find((texture) => texture.id === activeTextureId) ?? null;
  return (
    <SearchCombobox
      label={t('textures.label')}
      placeholder={t('textures.placeholder')}
      options={textures}
      optionKey={textureKey}
      optionName={textureName}
      selected={selected}
      onSelect={(texture) => {
        if (texture) onSelect(texture.id);
      }}
      openLabel={t('textures.open')}
      resultsText={(count) => t('textures.results', { count })}
      noneText={t('textures.none')}
    />
  );
}
