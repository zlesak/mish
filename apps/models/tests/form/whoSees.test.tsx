// @vitest-environment jsdom
// Before a model is published the form says who will see it, and a refusal of an empty file says so.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { findingText, serverReason } from '../../src/form/findingText';
import { ModelSaveBar } from '../../src/form/ModelSaveBar';
import { WarningsDialog } from '../../src/form/SaveDialogs';
import { startSaveState } from '../../src/form/saveState';
import { loadI18n } from '../render';

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`models:${key}`, options);
beforeAll(async () => {
  i18n = await loadI18n();
  await import('@mish/ui/dialog');
});
afterEach(cleanup);

const nothing = () => undefined;
const bar = (over: { published?: boolean; errors?: number } = {}) =>
  render(
    <I18nextProvider i18n={i18n}>
      <ModelSaveBar
        ref={null}
        baseId="f"
        state={startSaveState(false)}
        editing={false}
        published={over.published ?? false}
        publishUnknown={false}
        blocked={false}
        takesLong={false}
        errors={over.errors ?? 0}
        warnings={0}
        pending={0}
        files={{ count: 1, size: 10 }}
        onCancel={nothing}
        onSaveDraft={nothing}
        onPublish={nothing}
      />
    </I18nextProvider>,
  );
const dialog = (published: boolean) =>
  render(
    <I18nextProvider i18n={i18n}>
      <WarningsDialog
        open
        warnings={[]}
        editing={published}
        published={published}
        onClose={nothing}
        onSaveDraft={nothing}
        onPublish={nothing}
      />
    </I18nextProvider>,
  );

describe('who will see a published model', () => {
  it('stands beside "Publikovat" and describes it', () => {
    bar();
    const button = screen.getByRole('button', { name: t('form.publish') });
    const said = screen.getByText(t('whoSees'));
    expect(button.getAttribute('aria-describedby')).toContain(said.id);
  });

  it('is left out for a published model and while something blocks publishing', () => {
    bar({ published: true });
    expect(screen.queryByText(t('whoSees'))).toBeNull();
    cleanup();
    bar({ errors: 1 });
    expect(screen.queryByText(t('whoSees'))).toBeNull();
  });

  it('is in the window of warnings before the first publishing only', async () => {
    dialog(false);
    expect(await screen.findByText(t('whoSees'))).toBeTruthy();
    cleanup();
    dialog(true);
    await screen.findByRole('alertdialog');
    expect(screen.queryByText(t('whoSees'))).toBeNull();
  });
});

describe('an empty file refused by the server', () => {
  it('is said as by the check in the browser, not as a wrong format', () => {
    const code = serverReason({ code: 'FILE_TYPE_MISMATCH', errors: [{ code: 'FILE_EMPTY' }] });
    expect(code).toBe('FILE_EMPTY');
    const said = findingText(i18n.getFixedT(null, 'models'), {
      code: code!,
      severity: 'error',
      fileName: 'a.csv',
    });
    expect(said).toBe(t('check.FILE_EMPTY', { file: 'a.csv' }));
  });
});
