// @vitest-environment jsdom
// #1045: the teacher's hint is text at the field of an open answer, tied to it, not a placeholder that goes away.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { OpenTextInput } from '../../src/player/questions';
import { TrialContext } from '../../src/player/source';

afterEach(cleanup);
const nothing = () => undefined;

async function show(placeholder?: string, text = '') {
  const i18n = await createI18n({ namespaces: ['quiz-player'] });
  const question = { questionId: 'q', number: 1, type: 'OPEN_TEXT', questionText: 'Kost?', points: 1 } as const;
  render(
    <I18nextProvider i18n={i18n}>
      <OpenTextInput
        question={placeholder === undefined ? question : { ...question, placeholder }}
        answer={{ type: 'OPEN_TEXT', text }}
        onChange={nothing}
        onDraft={nothing}
        onFlush={nothing}
      />
    </I18nextProvider>,
  );
  const field = screen.getByRole<HTMLInputElement>('textbox');
  const described = field
    .getAttribute('aria-describedby')!
    .split(' ')
    .map((id) => document.getElementById(id)!.textContent);
  return { field, described, own: i18n.t('quiz-player:player.open.hint') };
}

describe('the hint of an open question', () => {
  it('stays above a filled field as its description, said once', async () => {
    const { field, described, own } = await show('Odpovězte latinsky.', 'femur');
    expect(described).toEqual(['Odpovězte latinsky.', own]);
    expect(screen.getAllByText('Odpovězte latinsky.')).toHaveLength(1);
    expect(field.hasAttribute('placeholder')).toBe(false);
    const hint = screen.getByText('Odpovězte latinsky.');
    expect(hint.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a question without one looks as before', async () => {
    const { field, described, own } = await show();
    expect(described).toEqual([own]);
    expect(field.previousElementSibling?.tagName).toBe('LABEL');
  });
});

describe('the hint of an open question in a trial (ASM-093)', () => {
  it('claims no saving', async () => {
    const i18n = await createI18n({ namespaces: ['quiz-player'] });
    const question = { questionId: 'q', number: 1, type: 'OPEN_TEXT', questionText: 'Kost?', points: 1 } as const;
    render(
      <I18nextProvider i18n={i18n}>
        <TrialContext value={true}>
          <OpenTextInput
            question={question}
            answer={undefined}
            onChange={nothing}
            onDraft={nothing}
            onFlush={nothing}
          />
        </TrialContext>
      </I18nextProvider>,
    );
    const id = screen.getByRole('textbox').getAttribute('aria-describedby')!;
    expect(document.getElementById(id)!.textContent).toBe(i18n.t('quiz-player:player.open.hintTrial'));
    expect(screen.queryByText(/ukládá/)).toBeNull();
  });
});

describe('ASM-094: whether diacritics count is said at the field', () => {
  it.each([
    [false, false, 'player.open.hint'],
    [false, true, 'player.open.hintDiacritics'],
    [true, false, 'player.open.hintTrial'],
    [true, true, 'player.open.hintTrialDiacritics'],
  ])('trial %s, required %s', async (trial, required, key) => {
    const i18n = await createI18n({ namespaces: ['quiz-player'] });
    const question = { questionId: 'q', number: 1, type: 'OPEN_TEXT', questionText: 'Kost?', points: 1 } as const;
    render(
      <I18nextProvider i18n={i18n}>
        <TrialContext value={trial}>
          <OpenTextInput
            question={required ? { ...question, requireDiacritics: true } : question}
            answer={undefined}
            onChange={nothing}
            onDraft={nothing}
            onFlush={nothing}
          />
        </TrialContext>
      </I18nextProvider>,
    );
    const said = document.getElementById(screen.getByRole('textbox').getAttribute('aria-describedby')!)!.textContent;
    expect(said).toBe(i18n.t(`quiz-player:${key}`));
    expect(said.startsWith(required ? 'Diakritika se počítá' : 'Na diakritice nezáleží')).toBe(true);
  });
});
