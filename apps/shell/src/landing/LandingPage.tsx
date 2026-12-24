import { useNavigationType } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';
import { Lower } from './Lower';
import { Interactive } from './Interactive';

/**
 * Public landing page (#116, #611): MISH shown on a real model. A sticky stage with the scan turns to what each step is
 * about (opening, chapter, list of structures, quiz), then features, the part for teachers, both faculties and the call
 * to sign in; a link to the information page (#39). Pre-rendered at build (VO-06, landing/prerender.tsx) so the first
 * paint needs no JS; the prerendered buttons are the visitor's, a signed-in user gets the overview and the models.
 */
export function LandingPage() {
  const { t } = useTranslation('shell');
  const navigation = useNavigationType();
  return (
    <ShellPage
      title={t('home.title')}
      sceneContent={(heading) => (
        <>
          <Interactive heading={heading} navigation={navigation} />
          <Lower />
        </>
      )}
    />
  );
}
