import { ConfigError } from '@mish/service-kit';

/** Injection token of the release commit (string). */
export const RELEASE_COMMIT = 'RELEASE_COMMIT';

const SHA = /^[0-9a-f]{40}$/;

/**
 * The git SHA the running image was built from: build arg → RELEASE_COMMIT (infra/docker/app.Dockerfile). GET
 * /api/health reports it, so a deploy can check that the new release really answers (infra/deploy/verify.sh). Outside
 * an image (pnpm dev, tests) it is "dev". A commit is public information; nothing else of the build is exposed.
 */
export function releaseCommit(env: Readonly<Record<string, string | undefined>>): string {
  const value = env['RELEASE_COMMIT'];
  if (value === undefined || value === '') return 'dev';
  if (!SHA.test(value)) throw new ConfigError(['RELEASE_COMMIT: must be a full 40-character git SHA']);
  return value;
}
