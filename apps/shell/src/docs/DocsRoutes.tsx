import { useParams } from 'react-router';
import { DocsGuidePage } from './DocsGuidePage';
import { DocsOverviewPage } from './DocsOverviewPage';

/** The lazy chunk of the documentation: the overview (`/dokumentace`) or a guide (`/dokumentace/:guideId`). */
export default function DocsRoutes() {
  const { guideId } = useParams();
  return guideId ? <DocsGuidePage guideId={guideId} /> : <DocsOverviewPage />;
}
