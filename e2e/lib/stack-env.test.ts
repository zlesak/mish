import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { composeProject, REPO_ROOT, stackContainer, stackEnvFile, stackStateDir } from './stack-env';

const root = '/repo';

describe('stackEnvFile', () => {
  it('takes an explicit ENV_FILE, whatever STATE_DIR says; a relative one from the repository root (as stack.sh)', () => {
    expect(stackEnvFile({ ENV_FILE: '/x/other.env', STATE_DIR: 'e2e/.stack2' }, root)).toBe('/x/other.env');
    expect(stackEnvFile({ ENV_FILE: 'e2e/.stack2/stack.env' }, root)).toBe('/repo/e2e/.stack2/stack.env');
  });

  it('derives the file from STATE_DIR when ENV_FILE is not set (the second slot)', () => {
    expect(stackEnvFile({ STATE_DIR: 'e2e/.stack2' }, root)).toBe('/repo/e2e/.stack2/stack.env');
    expect(stackEnvFile({ STATE_DIR: '/abs/state' }, root)).toBe('/abs/state/stack.env');
  });

  it('falls back to the default slot e2e/.stack when neither is set', () => {
    expect(stackEnvFile({}, root)).toBe('/repo/e2e/.stack/stack.env');
    expect(stackEnvFile({ ENV_FILE: '', STATE_DIR: '' }, root)).toBe('/repo/e2e/.stack/stack.env');
  });

  it('resolves against the repository root by default', () => {
    expect(stackStateDir({})).toBe(`${REPO_ROOT}/e2e/.stack`);
    expect(existsSync(path.join(REPO_ROOT, 'e2e/scripts/stack.sh'))).toBe(true);
  });
});

describe('composeProject', () => {
  it('is mishv1-e2e by default and COMPOSE_PROJECT_NAME otherwise', () => {
    expect(composeProject({})).toBe('mishv1-e2e');
    expect(composeProject({ COMPOSE_PROJECT_NAME: '' })).toBe('mishv1-e2e');
    expect(composeProject({ COMPOSE_PROJECT_NAME: 'mishv1-e2e2' })).toBe('mishv1-e2e2');
    expect(stackContainer('mongo', { COMPOSE_PROJECT_NAME: 'mishv1-e2e2' })).toBe('mishv1-e2e2-mongo-1');
    expect(stackContainer('app', {})).toBe('mishv1-e2e-app-1');
  });
});
