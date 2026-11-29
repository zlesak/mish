// Rsbuild config used by Storybook (storybook-react-rsbuild reads it): the same React plugin as the apps; the core is
// taken from src/ (as in tsconfig `paths`), so Storybook builds without a build of this package.
import path from 'node:path';
import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';

export default defineConfig({
  plugins: [pluginReact()],
  resolve: { alias: { '@mish/content$': path.join(import.meta.dirname, 'src/index.ts') } },
});
