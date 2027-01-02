import type { INestApplication } from '@nestjs/common';
import { applyServiceKit, KIT_MATRIX, requiredRoles, type PermissionMatrix } from '@mish/service-kit';
import express, { type Express } from 'express';
import type { Server } from 'node:http';
import { LEARNING_EVENTS_BODY_LIMIT, LEARNING_EVENTS_PATH } from './modules/analytics';
import {
  ATTEMPT_ANSWER_BODY_LIMIT,
  ATTEMPT_ANSWER_BODY_LIMIT_PATH,
  TRIAL_SCORE_BODY_LIMIT,
  TRIAL_SCORE_BODY_LIMIT_PATH,
} from './modules/assessment';
import {
  CHAPTER_BODY_LIMIT,
  CHAPTER_BODY_LIMIT_PATH,
  CHAPTER_TOO_LARGE,
  CHAPTER_WRITE_OPERATIONS,
} from './modules/chapters';
import { MODELS_JSON_BODY_LIMIT } from './modules/models';
import { QUIZ_BODY_LIMIT, QUIZ_BODY_LIMIT_PATH, QUIZ_WRITE_OPERATIONS } from './modules/quizzes';
import { RUM_BODY_LIMIT } from './modules/rum';
import { limitRequests } from './shared/request-limit';

/** The operations whose JSON bodies may exceed the default limit on /api/models (createModel, updateModel). */
export const MODEL_WRITE_OPERATIONS = ['createModel', 'updateModel'] as const;

/** Every route lives under /api: nginx (infra/) forwards the full /api/... path to the app unchanged. */
export const API_PREFIX = 'api';

/**
 * nginx is the only hop in front of the app and *sets* X-Forwarded-For to the peer it saw (infra/nginx/snippets/
 * proxy.conf). Trusting exactly one hop makes req.ip that address; trusting more (or `true`) would let a client pick
 * its own address by sending X-Forwarded-For (threat model T-B2-02).
 */
export const TRUSTED_PROXY_HOPS = 1;

/**
 * The Express instance under Nest. Settings that shape the router must be set before Nest touches it (Express creates
 * its router lazily, with the options of that moment), so they live here and not in configureApp.
 * - case-sensitive routing: Express matches paths case-insensitively by default, nginx case-sensitively, so
 *   /api/Health/ready would slip past the gateway's /api/health/* block to the probe (DEVCR-V4 M1). One spelling per
 *   route, as in docs/api.
 * - strict routing: likewise /api/rum/ is not /api/rum, so a trailing slash cannot step around a gateway location
 *   that names the exact path (DEVCR-V4 r2-m3). No path in docs/api ends with a slash.
 */
export function createExpress(): Express {
  const instance = express();
  instance.set('case sensitive routing', true);
  instance.set('strict routing', true);
  instance.set('trust proxy', TRUSTED_PROXY_HOPS);
  return instance;
}

/** App-wide settings shared by main.ts and the tests, so the tests exercise the same routes as production. */
export function configureApp<T extends INestApplication>(app: T): T {
  // First: it times every request from its headers on, also one that is refused before any route.
  app.use(limitRequests(app.getHttpServer() as Server));
  // The public RUM intake reads at most 8 kB from anyone (T-B1-06). Two paths take more, but only from a verified
  // caller whose roles pass the matrix role gate of the operations that need it; anyone else keeps the default 100 kB
  // and a larger body of theirs is never read or parsed (gated `bodyLimits`, DEVCR-M2-5 MAJOR-1, DEVCR-M2-4 MINOR-1):
  // - chapter writes carry a whole document of up to 2 MiB (T-B7-04, CONTENT_LIMITS.requestBytes = the stored
  //   document, R58: the editor uploads pictures itself since V11-6; the nginx chapter location has the same limit and
  //   the same answer above it, 413 CHAPTER_TOO_LARGE, #234);
  // - createModel / updateModel carry the model's thumbnail in `description` (MOD-017), up to 800 KiB of JSON. The
  //   path is a prefix, so it also covers /api/models/uploads: harmless, the parser reads only application/json and
  //   the upload is multipart, never touched.
  // One path takes less: an answer save (R42, at most 16 KiB; nginx has the same limit), so a flood of saves cannot make
  // the app read and parse 100 kB each. Everything else keeps the kit's default.
  const matrix = app.get<PermissionMatrix>(KIT_MATRIX);
  const rolesOf = (operations: readonly string[]) => [
    ...new Set(operations.flatMap((op) => requiredRoles(matrix, op))),
  ];
  applyServiceKit(app, {
    bodyLimits: {
      [`/${API_PREFIX}/rum`]: RUM_BODY_LIMIT,
      // Learning events from the browser (AN-042): at most 20 small events, 8 kB like RUM, 413 before the guards.
      [LEARNING_EVENTS_PATH]: LEARNING_EVENTS_BODY_LIMIT,
      [CHAPTER_BODY_LIMIT_PATH]: {
        limit: CHAPTER_BODY_LIMIT,
        roles: rolesOf(CHAPTER_WRITE_OPERATIONS),
        tooLarge: CHAPTER_TOO_LARGE,
      },
      [`/${API_PREFIX}/models`]: { limit: MODELS_JSON_BODY_LIMIT, roles: rolesOf(MODEL_WRITE_OPERATIONS) },
      [ATTEMPT_ANSWER_BODY_LIMIT_PATH]: ATTEMPT_ANSWER_BODY_LIMIT,
      // The score of a trial carries the whole of it in one body.
      [TRIAL_SCORE_BODY_LIMIT_PATH]: { limit: TRIAL_SCORE_BODY_LIMIT, roles: rolesOf(['scoreQuizTrial']) },
      [QUIZ_BODY_LIMIT_PATH]: { limit: QUIZ_BODY_LIMIT, roles: rolesOf(QUIZ_WRITE_OPERATIONS) },
    },
  });
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
  return app;
}
