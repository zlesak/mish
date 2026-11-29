// @ts-check
// tsc emits only JS and declarations; the renderer's CSS Module is copied next to its compiled module, so the apps'
// bundler (Rsbuild) resolves `./ContentView.module.css` from dist/react as it does from src/react.
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
for (const file of readdirSync(path.join(root, 'src/react'))) {
  if (!file.endsWith('.css')) continue;
  mkdirSync(path.join(root, 'dist/react'), { recursive: true });
  copyFileSync(path.join(root, 'src/react', file), path.join(root, 'dist/react', file));
}
