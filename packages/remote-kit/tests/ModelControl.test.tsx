// #994: one control for the model a chapter or a question holds.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ModelControl, type ModelControlProps } from '../src/ModelControl';

vi.mock('../src/ModelPicture', () => ({
  ModelPicture: ({ pictureId }: { pictureId: string }) => <img alt="" data-picture={pictureId} />,
}));
// The menu loads with the first press; a busy machine needs longer for it than a query waits.
beforeAll(async () => {
  await import('@mish/ui/menu');
}, 30_000);
afterEach(cleanup);

const client = new QueryClient();
const control = (props: ModelControlProps) => (
  <QueryClientProvider client={client}>
    <ModelControl {...props} />
  </QueryClientProvider>
);
const model = { id: 'm1', name: 'Femur', pictureId: 'p1' };

describe('ModelControl', () => {
  it('without a model and with choosing alone: one button, which chooses', () => {
    const run = vi.fn();
    render(
      control({
        label: 'Vybrat model: Kapitola',
        empty: 'Vybrat model',
        hint: 'Zatím žádný',
        actions: [{ label: 'Vybrat model', run }],
      }),
    );
    const button = screen.getByRole('button', { name: 'Vybrat model: Kapitola' });
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.textContent).toContain('Zatím žádný');
    // The name is the text itself, not a label in its place, and the line under is the description (WCAG 2.5.3).
    expect(button.hasAttribute('aria-label')).toBe(false);
    const hint = screen.getByText('Zatím žádný');
    expect(hint.getAttribute('aria-hidden')).toBe('true');
    expect(button.getAttribute('aria-describedby')).toBe(hint.id);
    fireEvent.click(button);
    expect(run).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('with a model: its picture and name, and a menu of the actions; the focus is back on it before one runs', async () => {
    let focused: Element | null = null;
    const run = vi.fn(() => {
      focused = document.activeElement;
    });
    render(
      control({
        label: 'Femur – možnosti modelu',
        model,
        empty: '',
        actions: [
          { label: 'Změnit model', run },
          { label: 'Prohlédnout model', run: vi.fn() },
        ],
      }),
    );
    const trigger = screen.getByRole('button', { name: 'Femur – možnosti modelu' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.textContent).toContain('Femur');
    expect(trigger.querySelector('[data-picture="p1"]')).not.toBeNull();
    fireEvent.click(trigger);
    const item = await screen.findByRole('menuitem', { name: 'Změnit model' });
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
    fireEvent.keyDown(item, { key: 'Enter' });
    fireEvent.keyUp(item, { key: 'Enter' });
    await waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(focused).toBe(screen.getByRole('button', { name: 'Femur – možnosti modelu' }));
  });

  it('with a model and one action alone: a press runs it, with no menu', () => {
    const run = vi.fn();
    render(control({ label: 'Femur – změnit model', model, empty: '', actions: [{ label: 'Změnit model', run }] }));
    const button = screen.getByRole('button', { name: 'Femur – změnit model' });
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(button);
    expect(run).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(button);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a model without a picture has the neutral sign in its place', () => {
    const { container } = render(control({ label: 'x', model: { id: 'm1', name: 'Femur' }, empty: '', actions: [] }));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('keeps the keyboard when an action takes the model and the menu with it', async () => {
    const actions = (run: () => void) => [
      { label: 'Změnit model', run: vi.fn() },
      { label: 'Vrátit model kapitoly', run },
    ];
    const without = control({
      label: 'Vybrat model: 1',
      empty: 'Vybrat model',
      actions: [{ label: 'Vybrat model', run: vi.fn() }],
    });
    const view = render(<></>);
    view.rerender(control({ label: 'Femur', model, empty: '', actions: actions(() => view.rerender(without)) }));
    fireEvent.click(screen.getByRole('button', { name: 'Femur' }));
    const item = await screen.findByRole('menuitem', { name: 'Vrátit model kapitoly' });
    fireEvent.keyDown(item, { key: 'Enter' });
    fireEvent.keyUp(item, { key: 'Enter' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Vybrat model: 1' })));
  });
});
