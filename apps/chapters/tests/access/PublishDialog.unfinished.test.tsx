// @vitest-environment jsdom
// #1070: a date begun and not finished in "Komu kapitolu zpřístupnit" stops the publish.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { DEFAULT_CHOICE, NO_READERS, type ChoiceProblem } from '../../src/access/publish-choice';
import { PublishDialog } from '../../src/editor/PublishDialog';
import { loadI18n, testQueryClient } from '../render';

let i18n: I18n;
beforeAll(async () => {
  i18n = await loadI18n();
  await Promise.all([import('@mish/ui/dialog'), import('../../src/access/PublishAccess')]);
}, 60_000);
afterEach(cleanup);

const onPublish = vi.fn();
function Dialog({ days = {} }: { days?: { from?: string; to?: string } }) {
  const [problem, setProblem] = useState<ChoiceProblem | null>(null);
  return (
    <PublishDialog
      isOpen
      onClose={() => undefined}
      published={false}
      chapterId={undefined}
      content={{ blocks: [] } as never}
      warnings={[]}
      notes={[]}
      sentence={() => ''}
      choice={{ ...DEFAULT_CHOICE, audience: 'selected', groups: [{ id: 'g1', name: 'Kroužek' }], ...days }}
      choiceProblem={problem}
      refusal={null}
      readers={NO_READERS}
      onChoiceChange={() => undefined}
      onChoiceProblem={setProblem}
      onReadersChange={() => undefined}
      onPublish={onPublish}
    />
  );
}

describe.each(['cs', 'en'])('a date begun and not finished, %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
  });

  it.each(['from', 'to'])('in "%s": nothing is published, the field says so and takes the keyboard', async (day) => {
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={testQueryClient()}>
          <Dialog />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const field = await screen.findByLabelText(i18n.t(`access:add.${day}`));
    Object.defineProperty(field, 'validity', { configurable: true, get: () => ({ badInput: true }) });
    await userEvent.click(screen.getByRole('button', { name: i18n.t('chapters:editor.publishDialog.confirmPlain') }));
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('common:date.unfinished'));
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(onPublish).not.toHaveBeenCalled();
  });

  // Chromium takes a year typed halfway as a whole date ("202" is the year 0202).
  it.each(['from', 'to'])('a year not typed to the end in "%s" is the same', async (day) => {
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={testQueryClient()}>
          <Dialog days={{ [day]: '0202-03-05' }} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const field = await screen.findByLabelText(i18n.t(`access:add.${day}`));
    await userEvent.click(screen.getByRole('button', { name: i18n.t('chapters:editor.publishDialog.confirmPlain') }));
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('common:date.unfinished'));
    expect(document.activeElement).toBe(field);
    expect(onPublish).not.toHaveBeenCalled();
  });
});
