// Rsbuild config used by Storybook (storybook-react-rsbuild reads it): the same React plugin as the apps, so the
// automatic JSX runtime, CSS Modules and the `new Worker(new URL(...))` of the mask worker match the shell build.
import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';

export default defineConfig({ plugins: [pluginReact()] });
