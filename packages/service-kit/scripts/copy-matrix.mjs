// The permission matrix (docs/security/permissions.yaml) is data the kit reads at startup. It ships inside dist/ so the
// app image does not need docs/; turbo.json lists the YAML as an input, so a matrix change rebuilds the kit.
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
fs.copyFileSync(
  path.resolve(here, '../../../docs/security/permissions.yaml'),
  path.resolve(here, '../dist/permissions.yaml'),
);
