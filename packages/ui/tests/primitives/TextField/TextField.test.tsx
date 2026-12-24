// @vitest-environment jsdom
// TextField: one line by default, several with `multiline` (#664), with the same label, hint and length limit.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TextField } from '../../../src/primitives/TextField/TextField';

afterEach(cleanup);

describe('TextField', () => {
  it('is an input of one line', () => {
    render(<TextField label="Název" />);
    expect(screen.getByLabelText('Název').tagName).toBe('INPUT');
  });

  it('#664: with `multiline` it is a textarea that keeps line breaks', () => {
    render(
      <TextField label="Popis" description="Nápověda" multiline rows={4} maxLength={2000} defaultValue={'a\n\nb'} />,
    );
    const field = screen.getByLabelText<HTMLTextAreaElement>('Popis');
    expect(field.tagName).toBe('TEXTAREA');
    expect(field.rows).toBe(4);
    expect(field.maxLength).toBe(2000);
    expect(field.value).toBe('a\n\nb');
    expect(document.getElementById(field.getAttribute('aria-describedby')!)!.textContent).toBe('Nápověda');
  });
});
