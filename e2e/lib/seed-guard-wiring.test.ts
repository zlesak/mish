// #463: the seed guard is a teardown of every warm-up; a refactor of the projects must not drop it silently.
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

interface Project {
  name?: string;
  teardown?: string;
  testMatch?: RegExp | string | (RegExp | string)[];
}

async function projects(): Promise<Project[]> {
  vi.stubEnv('BASE_URL', 'https://localhost:9543');
  vi.resetModules();
  const config = (await import('../playwright.config')).default as { projects: Project[] };
  return config.projects;
}

const matches = (testMatch: Project['testMatch'], file: string) =>
  [testMatch ?? []].flat().some((m) => (typeof m === 'string' ? file.endsWith(m) : m.test(file)));

describe('seed guard wiring (playwright.config.ts)', () => {
  it.each(['chromium', 'firefox', 'webkit'])(
    'warm-up-%s has its seed-guard teardown, which runs the guard',
    async (b) => {
      const all = await projects();
      expect(all.find((p) => p.name === `warm-up-${b}`)?.teardown).toBe(`seed-guard-${b}`);
      const guard = all.find((p) => p.name === `seed-guard-${b}`);
      expect(guard).toBeDefined();
      expect(matches(guard!.testMatch, 'setup/seed-guard.teardown.ts')).toBe(true);
      expect(matches(guard!.testMatch, 'setup/warm-up.setup.ts')).toBe(false);
    },
  );
});
