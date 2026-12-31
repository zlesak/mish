// @vitest-environment node
import { readdirSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

// MF-05 (route budgets): a shared module is not tree-shaken, so the shell provides `react-router`, `three` and
// `@tanstack/react-query` from its own entries of the used symbols (src/shared). Without them the release still works,
// only every route downloads more; this reads what the config hands to Module Federation.
vi.mock('@module-federation/rsbuild-plugin', () => ({
  pluginModuleFederation: (options: unknown) => ({ name: 'federation-under-test', options }),
}));

type Shared = Record<string, { import?: string | false; singleton?: boolean }>;

describe('the shared entries of the shell reach Module Federation', () => {
  it('every file of src/shared is what the shell provides for its singleton', async () => {
    const config = (await import('../rsbuild.config')).default as unknown as {
      plugins: { name?: string; options?: { shared?: Shared } }[];
    };
    const shared = config.plugins.find((plugin) => plugin.name === 'federation-under-test')!.options!.shared!;
    const own = {
      'react-router': './src/shared/react-router.ts',
      '@tanstack/react-query': './src/shared/react-query.ts',
      three: './src/shared/three.ts',
    };
    for (const [name, file] of Object.entries(own)) {
      expect(shared[name], name).toMatchObject({ singleton: true, import: file });
    }
    // A new entry file is listed above, so it is applied too.
    const files = readdirSync(new URL('../src/shared', import.meta.url)).map((file) => `./src/shared/${file}`);
    expect(files.sort()).toEqual(Object.values(own).sort());
  });
});
