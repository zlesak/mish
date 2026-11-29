// The cs text catalogs the tests compare the screens with (@mish/i18n). Separate from release.ts, which reads the
// assembled release: steps and specs that only need texts load without a release on disk (bddgen, CI step order).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { remoteNames } from '@mish/mf-config';
import shellCs from '../../packages/i18n/locales/cs/shell.json' with { type: 'json' };
import modelsCs from '../../packages/i18n/locales/cs/models.json' with { type: 'json' };
import chaptersCs from '../../packages/i18n/locales/cs/chapters.json' with { type: 'json' };
import docsCs from '../../packages/i18n/locales/cs/docs.json' with { type: 'json' };
import errorsCs from '../../packages/i18n/locales/cs/errors.json' with { type: 'json' };
import viewerCs from '../../packages/i18n/locales/cs/viewer.json' with { type: 'json' };

export const texts = {
  shell: shellCs,
  docs: docsCs,
  models: modelsCs,
  chapters: chaptersCs,
  errors: errorsCs,
  viewer: viewerCs,
};

/** A cs catalog text by reference `<namespace>:<dotted.key>` (features name texts this way). */
export function catalogText(ref: string): string {
  const [namespace, key] = ref.split(':');
  let value: unknown = (texts as Record<string, unknown>)[namespace ?? ''];
  for (const part of (key ?? '').split('.')) value = (value as Record<string, unknown> | undefined)?.[part];
  if (typeof value !== 'string') throw new Error(`no cs text ${ref}`);
  return value;
}
/** cs catalog of every remote of the release (its namespace has the remote's name): each start page has `page.title`. */
export const remoteTexts: Record<string, { page: { title: string } }> = Object.fromEntries(
  remoteNames.map((name) => [
    name,
    JSON.parse(readFileSync(path.resolve(import.meta.dirname, `../../packages/i18n/locales/cs/${name}.json`), 'utf8')),
  ]),
);
