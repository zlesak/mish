// A catalogue that does not arrive (#647): known to the page, and it can be asked for again.
import { expect, it, vi } from 'vitest';
import { createI18n } from '../src/i18n';
import { catalogFailures } from '../src/failures';

// The first read of each of these two fails, like a chunk that did not arrive.
const reads = vi.hoisted(() => ({ errors: 0, shell: 0 }));
vi.mock('../locales/cs/errors.json', () => ({
  get default() {
    if (reads.errors++ === 0) throw new Error('Loading chunk 3 failed.');
    return { probe: 'arrived' };
  },
}));
vi.mock('../locales/cs/shell.json', () => ({
  get default() {
    if (reads.shell++ < 2) throw new Error('Loading chunk 4 failed.');
    return { probe: 'arrived later' };
  },
}));

vi.mock('../locales/en/models.json', () => ({
  get default(): never {
    throw new Error('Loading chunk 5 failed.');
  },
}));

it('says that a catalogue is missing until a retry brings it', async () => {
  const i18n = await createI18n({ language: 'cs' });
  const failures = catalogFailures(i18n);
  const heard = vi.fn();
  failures.subscribe(heard);
  expect(failures.missing()).toBe(true);
  expect(i18n.t('errors:probe')).toBe('probe');

  await failures.retry();
  expect(failures.missing()).toBe(false);
  expect(i18n.t('errors:probe')).toBe('arrived');
  expect(heard).toHaveBeenCalled();
});

it('hears of one that fails later, and keeps saying so while the retry fails', async () => {
  const i18n = await createI18n({ language: 'cs' });
  const failures = catalogFailures(i18n);
  const heard = vi.fn();
  failures.subscribe(heard);
  expect(failures.missing()).toBe(false);

  await i18n.loadNamespaces('shell');
  expect(heard).toHaveBeenCalled();
  expect(failures.missing()).toBe(true);
  await failures.retry();
  expect(failures.missing()).toBe(true);
  await failures.retry();
  expect(failures.missing()).toBe(false);
  expect(i18n.t('shell:probe')).toBe('arrived later');
});

it('counts what the language in use lacks, not what another one did', async () => {
  const i18n = await createI18n({ language: 'cs' });
  const failures = catalogFailures(i18n);
  const heard = vi.fn();
  failures.subscribe(heard);

  await i18n.changeLanguage('en');
  await i18n.loadNamespaces('models');
  expect(failures.missing()).toBe(true);
  heard.mockClear();
  await i18n.changeLanguage('cs');
  expect(heard).toHaveBeenCalled();
  expect(failures.missing()).toBe(false);
  await i18n.changeLanguage('en');
  expect(failures.missing()).toBe(true);
});
