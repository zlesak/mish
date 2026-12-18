// #381 (DEVCR MINOR-1): `remote` of a RUM batch is a closed set: the shell, every Module Federation remote of the
// release and `Other` (the collector's @mish/rum RUM_REMOTES, the server's zod schema). The contract had drifted from
// it (quizzes missing); a new remote must now change docs/api/rum.yaml too.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { remoteNames } from '@mish/mf-config';

const root = path.resolve(import.meta.dirname, '../../..');
type Rum = { components: { schemas: { RumBatch: { properties: { remote: { enum: string[] } } } } } };
const rum = parse(readFileSync(path.join(root, 'docs/api/rum.yaml'), 'utf8')) as Rum;

describe('docs/api/rum.yaml RumBatch.remote', () => {
  it('is the shell, exactly the remotes of tools/mf-config and Other', () => {
    expect([...rum.components.schemas.RumBatch.properties.remote.enum].sort()).toEqual(
      ['shell', ...remoteNames, 'Other'].sort(),
    );
  });
});
