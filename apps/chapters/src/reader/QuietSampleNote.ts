// CH-078: for a teacher the public sample's mark is only a note, beside work that does not depend on it: when its code
// does not arrive, nothing stands in its place (the administrator's buttons say so, ChapterReader).
import { lazy } from 'react';

export const QuietSampleNote = lazy(() =>
  import('./PublicSampleControl').then(
    (m) => ({ default: m.PublicSampleNote }),
    () => ({ default: () => null }),
  ),
);
