// Where the e2e compose stack of this run lives, resolved the same way as e2e/scripts/stack.sh, so a second Docker slot
// (another COMPOSE_PROJECT_NAME and STATE_DIR) is read from its own containers and env file, never the default slot's:
//
//   COMPOSE_PROJECT_NAME   default mishv1-e2e
//   STATE_DIR              default e2e/.stack
//   ENV_FILE               default $STATE_DIR/stack.env; an explicit value wins
//
// A relative STATE_DIR or ENV_FILE is taken from the repository root in both places (stack.sh runs from anywhere, the
// suite from e2e/), so the same value names the same file.
//
// Pure functions of the environment, so lib/stack-env.test.ts covers them without a stack.
import path from 'node:path';

type Env = Readonly<Record<string, string | undefined>>;

/** The repository root (this file is e2e/lib/stack-env.ts). */
export const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

/** Compose project of the stack (the default slot: mishv1-e2e). */
export function composeProject(env: Env = process.env): string {
  return env['COMPOSE_PROJECT_NAME'] || 'mishv1-e2e';
}

/** Name of one of the stack's containers, e.g. `stackContainer('mongo')` = `mishv1-e2e-mongo-1`. */
export function stackContainer(service: string, env: Env = process.env): string {
  return `${composeProject(env)}-${service}-1`;
}

/** The stack's state directory (absolute). */
export function stackStateDir(env: Env = process.env, root: string = REPO_ROOT): string {
  return path.resolve(root, env['STATE_DIR'] || 'e2e/.stack');
}

/** The stack's env file (absolute): an explicit ENV_FILE, else `stack.env` in the state directory. */
export function stackEnvFile(env: Env = process.env, root: string = REPO_ROOT): string {
  const file = env['ENV_FILE'];
  return file ? path.resolve(root, file) : path.join(stackStateDir(env, root), 'stack.env');
}
