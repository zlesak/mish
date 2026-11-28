// Shared singletons per ADR 0001 / MF-01. Same object for shell and every remote.
import { versions } from './versions.mjs';

const single = (pkg, version = versions[pkg]) => ({
  singleton: true,
  requiredVersion: version,
  strictVersion: true,
  version,
});

export const shared = {
  react: single('react'),
  'react/jsx-runtime': single('react', versions.react),
  'react-dom': single('react-dom'),
  'react-dom/client': single('react-dom', versions['react-dom']),
  'react-router': single('react-router'),
  '@tanstack/react-query': single('@tanstack/react-query'),
  '@mish/ui': single('@mish/ui'),
  '@mish/3d-viewer': single('@mish/3d-viewer'),
  three: single('three'),
};
