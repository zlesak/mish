import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../src/testing/repo';
import { PROBLEM_CODES, toProblem, unwrap, ProblemException } from '../../src/result/problem';
import { err, ok } from '../../src/result/result';

describe('Problem (KD-02, docs/api/common.yaml)', () => {
  it('knows exactly the ProblemCode enum of the contract', () => {
    const common = parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/api/common.yaml'), 'utf8')) as {
      components: { schemas: { ProblemCode: { enum: string[] } } };
    };
    expect([...PROBLEM_CODES].sort()).toEqual([...common.components.schemas.ProblemCode.enum].sort());
  });

  it('renders ROLE_REQUIRED as the contract example: 403, /problems/forbidden, params.roles', () => {
    expect(toProblem({ code: 'ROLE_REQUIRED', params: { roles: ['teacher'] } }, 'req-1')).toEqual({
      type: '/problems/forbidden',
      title: 'Forbidden',
      status: 403,
      code: 'ROLE_REQUIRED',
      params: { roles: ['teacher'] },
      instance: 'req-1',
    });
  });

  it.each([
    ['REQUEST_INVALID', 400],
    ['UNAUTHENTICATED', 401],
    ['NOT_PERMITTED', 403],
    ['NOT_FOUND', 404],
    ['VERSION_CONFLICT', 409],
    ['MODEL_IN_USE', 409],
    ['VALIDATION_FAILED', 422],
    ['MALWARE_DETECTED', 422],
    ['FILE_TOO_LARGE', 413],
    ['FILE_TYPE_MISMATCH', 422],
    ['FILE_SCAN_PENDING', 409],
    ['MODEL_PROCESSING', 409],
    ['CSV_INVALID', 422],
    ['MODEL_NOT_PUBLISHED', 422],
    ['CONTENT_INVALID', 422],
    ['ARCHIVE_REJECTED', 422],
    ['ATTEMPT_CLOSED', 409],
    ['ATTEMPT_LIMIT_REACHED', 422],
    ['QUIZ_NEEDS_REPAIR', 422],
    ['QUIZ_PAST_DUE', 422],
    ['ANSWER_INVALID', 422],
    ['AREA_NOT_FOUND', 422],
    ['IMAGE_QUOTA_EXCEEDED', 422],
    ['GROUP_LIMIT_REACHED', 422],
    ['COURSE_LIMIT_REACHED', 422],
    ['CHAPTER_TOO_LARGE', 413],
    ['INTERNAL_ERROR', 500],
    ['SERVICE_UNAVAILABLE', 503],
  ] as const)('%s → %i', (code, status) => {
    expect(toProblem({ code }).status).toBe(status);
  });

  it('SERVICE_UNAVAILABLE is an outage: 503 "Service unavailable" with no extra status needed', () => {
    expect(toProblem({ code: 'SERVICE_UNAVAILABLE' })).toEqual({
      type: 'about:blank',
      title: 'Service unavailable',
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  it('unwrap returns the value of ok and throws the error of err as ProblemException', () => {
    expect(unwrap(ok(5))).toBe(5);
    expect(() => unwrap(err({ code: 'VERSION_CONFLICT', params: { currentVersion: 7 } }))).toThrow(ProblemException);
  });
});
