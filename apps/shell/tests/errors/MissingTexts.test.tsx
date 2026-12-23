// @vitest-environment jsdom
// A catalogue that does not arrive (#647): the page stays with what was typed, a message that needs no catalogue says
// so, and its retry brings the texts in.
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, useTranslation } from '@mish/i18n';
import { PAGE_TITLE_ID } from '@mish/ui/page';
import { MissingTexts } from '../../src/errors/MissingTexts';

const reads = vi.hoisted(() => ({ shell: 0 }));
vi.mock('../../../../packages/i18n/locales/cs/shell.json', () => ({
  get default() {
    if (reads.shell++ < 2) throw new Error('Loading chunk 3 failed.');
    return { app: { name: 'Arrived' } };
  },
}));
const courses = vi.hoisted(() => ({ reads: 0 }));
vi.mock('../../../../packages/i18n/locales/cs/courses.json', () => ({
  get default() {
    if (courses.reads++ < 1) throw new Error('Loading chunk 6 failed.');
    return {};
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

const press = () => {
  const button = screen.getByRole('button', { name: 'Zkusit znovu' });
  button.focus();
  fireEvent.click(button);
  return button;
};

it('takes one press at a time, and a later failure is said as a new one', async () => {
  reads.shell = 0;
  courses.reads = 0;
  const i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
  reads.shell = 2;
  const reload = vi.spyOn(i18n, 'reloadResources');
  render(<MissingTexts i18n={i18n} />);
  press();
  press();
  expect(reload).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());

  await act(() => i18n.loadNamespaces('courses'));
  expect((await screen.findByRole('alert')).textContent).toContain('Některé texty se nepodařilo načíst.');
});

it.each([
  ['back where the person was', true],
  ['to the heading of the page when they were nowhere', false],
])('after a retry the focus goes %s', async (_, typing) => {
  reads.shell = 0;
  const i18n = await createI18n({ language: 'cs', namespaces: ['shell'] });
  reads.shell = 2;
  render(
    <>
      <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
        Page
      </h1>
      <input aria-label="note" />
      <MissingTexts i18n={i18n} />
    </>,
  );
  if (typing) screen.getByRole('textbox').focus();
  press();
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(document.activeElement).toBe(typing ? screen.getByRole('textbox') : screen.getByRole('heading'));
});
