// @vitest-environment jsdom
// A catalogue that does not arrive (#647): the page stays with what was typed, a message that needs no catalogue says
// so, and its retry brings the texts in.
import { Suspense } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, useTranslation } from '@mish/i18n';
import { MissingTexts } from '../../src/errors/MissingTexts';

const reads = vi.hoisted(() => ({ shell: 0 }));
vi.mock('../../../../packages/i18n/locales/cs/shell.json', () => ({
  get default() {
    if (reads.shell++ < 2) throw new Error('Loading chunk 3 failed.');
    return { app: { name: 'Arrived' } };
  },
}));
const reportBoundaryError = vi.hoisted(() => vi.fn());
vi.mock('../../src/observability/rum', () => ({ reportBoundaryError }));

afterEach(cleanup);

function Page() {
  const { t } = useTranslation('shell');
  return (
    <>
      <h1>{t('app.name')}</h1>
      <input aria-label="note" />
    </>
  );
}

it('keeps the page and the typed text, says it in readable words and retries', async () => {
  const i18n = await createI18n({ language: 'cs' });
  render(
    <I18nextProvider i18n={i18n}>
      <MissingTexts i18n={i18n} />
      <Suspense fallback={<p>loading</p>}>
        <Page />
      </Suspense>
    </I18nextProvider>,
  );
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Některé texty se nepodařilo načíst.');
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'my note' } });

  fireEvent.click(screen.getByRole('button', { name: 'Zkusit znovu' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('obnovte stránku'));
  fireEvent.click(screen.getByRole('button', { name: 'Zkusit znovu' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Arrived');
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'my note');
  expect(reportBoundaryError).toHaveBeenCalledOnce();
});

it('speaks English on an English page', async () => {
  reads.shell = 0;
  const i18n = await createI18n({ language: 'en' });
  vi.spyOn(i18n, 'hasResourceBundle').mockReturnValue(false);
  render(<MissingTexts i18n={i18n} />);
  i18n.emit('failedLoading', 'en', 'shell', 'chunk');
  expect((await screen.findByRole('alert')).textContent).toContain('Some texts could not be loaded.');
});
