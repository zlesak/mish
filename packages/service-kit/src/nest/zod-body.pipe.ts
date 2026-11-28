import { Injectable, type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { ProblemException, type ProblemFieldError } from '../result/problem';
import { MALFORMED_BODY, malformedBody } from './body';

/**
 * Shape validation at the boundary (KD-03): 400 REQUEST_INVALID with one error per field, pointer into the body.
 * Pipes run after guards, so this comes after the permission checks (AUTH-021: non-owner with a bad body → 403).
 * Domain rules (422 VALIDATION_FAILED) belong to the module and return a Result.
 */
@Injectable()
export class ZodBody<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    if (value === MALFORMED_BODY) throw malformedBody();
    const parsed = this.schema.safeParse(value);
    if (parsed.success) return parsed.data;
    const errors: ProblemFieldError[] = parsed.error.issues.map((issue) => ({
      pointer: `/${issue.path.map((p) => String(p).replaceAll('~', '~0').replaceAll('/', '~1')).join('/')}`,
      code: issue.code.toUpperCase(),
    }));
    throw new ProblemException({ code: 'REQUEST_INVALID', errors });
  }
}
