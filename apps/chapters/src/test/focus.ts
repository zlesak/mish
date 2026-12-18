// #403: the import dialog's outcome (the summary or the failure notice) takes the focus when it replaces the progress
// and its focused button. It is a group named by its title (the summary: the dialog's new title; the failure: its own)
// and described by the rest of its text, so the focus reads the title once and then what happened; it holds no live
// region of its own: announced once, not twice.
import { waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';

/**
 * The focused outcome in `dialog`: named `name` (default: the dialog's title as it is when matched, it changes with
 * the phase), its description containing `text` when given.
 */
export async function focusedOutcome(
  dialog: HTMLElement,
  { name, text }: { name?: string; text?: string } = {},
): Promise<HTMLElement> {
  const dialogTitle = () =>
    document.getElementById(dialog.getAttribute('aria-labelledby')?.split(' ')[0] ?? '')?.textContent;
  const outcome = await within(dialog).findByRole('group', {
    name: (actual) => actual !== '' && actual === (name ?? dialogTitle()),
    ...(text === undefined ? {} : { description: (description: string) => description.includes(text) }),
  });
  await waitFor(() => expect(document.activeElement).toBe(outcome));
  const description = document.getElementById(outcome.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
  expect(description).not.toBe('');
  expect(description).not.toContain(outcome.getAttribute('aria-label')); // the title is read once
  expect(
    outcome.querySelector('[role="alert"], [role="status"], [aria-live="assertive"], [aria-live="polite"]'),
  ).toBeNull();
  return outcome;
}
