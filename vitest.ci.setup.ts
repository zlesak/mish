import { configure } from '@testing-library/dom';

// Shared setup file of every Testing Library suite (see vitest.ci.ts). On CI the default `findBy*` / `waitFor`
// timeout of 1 s is too short for the first, cold render on a slow runner; locally it stays, so slow tests show.
if (process.env['CI']) configure({ asyncUtilTimeout: 5000 });
