import { useId, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { foldSearch } from './foldSearch';
import styles from './SpecimenPanel.module.css';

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

/** From this many textures on there is a search among them. */
const SEARCH_FROM = 7;

const textureKey = (texture: TextureChoice) => (texture.id === null ? 'main' : `texture:${texture.id}`);

/**
 * The texture switch of the viewer: the textures are chosen directly, with a search among many of them. Only with more
 * than one texture to choose from.
 */
export function TextureList({ textures, activeTextureId, onSelect }: TextureListProps) {
  const { t } = useTranslation('viewer');
  const name = useId();
  const [query, setQuery] = useState('');
  if (textures.length < 2) return null;
  const searched = textures.length >= SEARCH_FROM ? foldSearch(query.trim()) : '';
  const found = searched ? textures.filter((texture) => foldSearch(texture.label).includes(searched)) : textures;
  return (
    <fieldset className={styles.textures}>
      <legend className={styles.label}>{t('textures.label')}</legend>
      {textures.length >= SEARCH_FROM ? (
        <>
          <input
            type="search"
            className={styles.search}
            aria-label={t('textures.placeholder')}
            placeholder={t('textures.placeholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // The first Escape clears the search, the next one closes the panel.
              if (event.key !== 'Escape' || !query) return;
              event.preventDefault();
              setQuery('');
            }}
          />
          <p className={styles.visuallyHidden} role="status">
            {searched ? t('textures.results', { count: found.length }) : ''}
          </p>
        </>
      ) : null}
      <div className={styles.textureList}>
        {found.map((texture) => (
          <label key={textureKey(texture)} className={styles.textureOption}>
            <input
              type="radio"
              name={name}
              checked={texture.id === activeTextureId}
              onChange={() => onSelect(texture.id)}
            />
            {texture.label}
          </label>
        ))}
      </div>
      {found.length === 0 ? <p className={styles.note}>{t('textures.none')}</p> : null}
    </fieldset>
  );
}
