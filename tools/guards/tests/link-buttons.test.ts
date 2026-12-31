// #994: a link that looks like a button takes its classes from @mish/ui (`linkButtonClass`); no app or package draws its own.
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

const own = /\.(primaryLink|quietLink|accentLink|linkButton|linkButtonSecondary)\b/;

describe('links that look like buttons', () => {
  it('no stylesheet of an app or a package defines one', () => {
    const offenders = globSync('{apps,packages}/*/src/**/*.css', { cwd: inRepo('.') }).filter((file) =>
      own.test(readFileSync(inRepo(file), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
