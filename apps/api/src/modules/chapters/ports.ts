import { Injectable } from '@nestjs/common';

// Ports of the `chapters` module to modules that are not in main yet. Each one is a DI token (abstract class) with an
// interim adapter that fails closed; the real module replaces the adapter when it lands. The models module is in main
// (M2-4): `chapters` imports ModelsModule and uses ModelsPublicApi from '../models' (index.ts only, AR-03).

// ---------------------------------------------------------------------------------------------------- users (M2-9)

/**
 * changeChapterOwner (#113, ADR 0005 R32): the new owner must be a known user with the teacher role (`users`, M2-9).
 */
export abstract class OwnerDirectory {
  abstract isTeacher(sub: string): Promise<boolean>;
}

/**
 * TODO(M2-9): replace with the `users` projection. Until then nobody qualifies, so changeChapterOwner answers 422
 * OWNER_NOT_TEACHER (orchestrator's decision: never hand a chapter to an unchecked sub; the UI comes in M2-13).
 */
@Injectable()
export class InterimOwnerDirectory extends OwnerDirectory {
  isTeacher(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
