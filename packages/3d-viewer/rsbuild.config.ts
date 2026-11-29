// Rsbuild config used by Storybook (storybook-react-rsbuild reads it): the same React plugin as the apps, so the
// automatic JSX runtime, CSS Modules and the mask worker (an isolated worker asset, @mish/mf-config) match the shell build.
import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginIsolatedWorkers } from '@mish/mf-config/isolated-worker';

export default defineConfig({ plugins: [pluginReact(), pluginIsolatedWorkers()] });
