import type { Principal, ResourceFacts } from '@mish/service-kit';
import { describe, expect, it } from 'vitest';
import { grantOfFile } from '../../../src/modules/models/model-file-access';

// FILE-019, FILE-028: which file of a model a caller who may read the model gets.

const resource = (snapshot: boolean) =>
  ({
    entity: { fileIds: ['now'], previousTrees: [{ fileIds: ['old'] }] },
    ownerId: 'o',
    conditions: { 'attempt-snapshot': snapshot },
  }) as unknown as ResourceFacts;
const caller = (role: string) => ({ sub: 'u', roles: new Set([role]) }) as unknown as Principal;

describe('grantOfFile', () => {
  it.each([
    ['now', 'student', false, 'current'],
    ['old', 'student', false, 'FILE_NOT_IN_SNAPSHOT'],
    ['old', 'student', true, 'older'],
    ['old', 'teacher', false, 'older'],
    ['old', 'admin', false, 'older'],
    ['other', 'student', true, 'FILE_NOT_IN_MODEL'],
    ['other', 'admin', false, 'FILE_NOT_IN_MODEL'],
  ] as const)('%s file, %s, in a snapshot: %s → %s', (file, role, snapshot, grant) => {
    expect(grantOfFile(resource(snapshot), caller(role), file)).toBe(grant);
  });
});
