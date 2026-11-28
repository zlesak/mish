// One place for the versions of shared singletons (MF-01: versions from one lockfile).
// Every app's package.json pins the same versions; e2e/singletons.spec.ts checks the build manifests agree.
export const versions = {
  react: '19.2.0',
  'react-dom': '19.2.0',
  'react-router': '7.9.4',
  '@tanstack/react-query': '5.90.5',
  three: '0.182.0',
  '@mish/ui': '0.1.0',
  '@mish/3d-viewer': '0.1.0',
};
