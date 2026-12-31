import { useTranslation } from '@mish/i18n';
import { composeLatin, termsOf, type CubeView, type LatinTerm, type ViewOrientation } from './cubeGeometry';

/**
 * What a view is called (#290, #1001): from which side of the body it looks, with the Latin direction. Only with an
 * orientation of the model; without one no side has a name.
 */
export function useViewNames(orientation: ViewOrientation | undefined) {
  const { t } = useTranslation('viewer');
  // Each key written out (not built from the term): the i18n check finds the texts in use by their keys.
  const words: Record<LatinTerm, { name: string; stem: string; abbr: string; from: string }> = {
    anterior: {
      name: t('cube.term.anterior.name'),
      stem: t('cube.term.anterior.stem'),
      abbr: t('cube.term.anterior.abbr'),
      from: t('cube.term.anterior.from'),
    },
    posterior: {
      name: t('cube.term.posterior.name'),
      stem: t('cube.term.posterior.stem'),
      abbr: t('cube.term.posterior.abbr'),
      from: t('cube.term.posterior.from'),
    },
    sinister: {
      name: t('cube.term.sinister.name'),
      stem: t('cube.term.sinister.stem'),
      abbr: t('cube.term.sinister.abbr'),
      from: t('cube.term.sinister.from'),
    },
    dexter: {
      name: t('cube.term.dexter.name'),
      stem: t('cube.term.dexter.stem'),
      abbr: t('cube.term.dexter.abbr'),
      from: t('cube.term.dexter.from'),
    },
    cranialis: {
      name: t('cube.term.cranialis.name'),
      stem: t('cube.term.cranialis.stem'),
      abbr: t('cube.term.cranialis.abbr'),
      from: t('cube.term.cranialis.from'),
    },
    caudalis: {
      name: t('cube.term.caudalis.name'),
      stem: t('cube.term.caudalis.stem'),
      abbr: t('cube.term.caudalis.abbr'),
      from: t('cube.term.caudalis.from'),
    },
  };
  const terms = (view: Pick<CubeView, 'vector'>) => (orientation ? termsOf(view.vector, orientation) : []);
  /** "Cranioanterior". */
  const latinName = (view: Pick<CubeView, 'vector'>) =>
    composeLatin(terms(view), (term, form) => words[term][form === 'stem' ? 'stem' : 'name']);
  /** "Shora zepředu". */
  const fromName = (view: Pick<CubeView, 'vector'>) => {
    const joined = terms(view)
      .map((term) => words[term].from.toLowerCase())
      .join(' ');
    return joined.charAt(0).toUpperCase() + joined.slice(1);
  };
  return { words, latinName, fromName };
}
