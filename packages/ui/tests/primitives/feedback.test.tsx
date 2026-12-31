// #66 and WCAG 4.1.3: status messages, loading and toasts.
import { act, render, screen } from '@testing-library/react';
import { UNSTABLE_ToastQueue as ToastQueue } from 'react-aria-components';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Notification } from '../../src/primitives/Notification/Notification';
import { Skeleton } from '../../src/primitives/Skeleton/Skeleton';
import { StatusBadge } from '../../src/primitives/StatusBadge/StatusBadge';
import { TextField } from '../../src/primitives/TextField/TextField';
import { ToastRegion } from '../../src/primitives/Toast/ToastRegion';
import { SUCCESS_TIMEOUT_MS, showToast, toastQueue, type ToastContent } from '../../src/primitives/Toast/toastQueue';

afterEach(() => {
  vi.useRealTimers();
  act(() => toastQueue.clear());
});

describe('Notification', () => {
  it('announces errors and warnings assertively, the rest politely', () => {
    render(
      <>
        <Notification tone="danger" title="Chyba" />
        <Notification tone="warning" title="Varování" />
        <Notification tone="success" title="Uloženo" />
        <Notification tone="info" title="Info" live="off" />
      </>,
    );
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['Chyba', 'Varování']);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Uloženo');
    expect(status.getAttribute('aria-live')).toBe('polite');
  });
});

describe('Skeleton', () => {
  it('without a label it is only the marked shapes, for a caller with its own live region', () => {
    const { container } = render(<Skeleton />);
    expect(container.querySelector('[role="status"], [aria-busy]')).toBeNull();
    expect(container.querySelector('[data-loading] > [aria-hidden="true"]')).not.toBeNull();
  });

  it('is aria-busy, hides the shapes and announces only the label', () => {
    const { container } = render(<Skeleton label="Načítání modelů" rows={2} />);
    expect(container.firstElementChild?.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('Načítání modelů');
    expect(container.querySelector('[aria-hidden="true"]')?.children).toHaveLength(2);
  });

  it('is marked data-loading: the e2e suite’s settle() waits until no placeholder is left (#483)', () => {
    const { container } = render(<Skeleton label="Načítání modelů" />);
    expect(container.firstElementChild?.hasAttribute('data-loading')).toBe(true);
    expect(container.querySelectorAll('[data-loading]')).toHaveLength(1);
  });
});

describe('StatusBadge', () => {
  it('always carries its status as text', () => {
    render(<StatusBadge tone="success" label="Publikováno" />);
    expect(screen.getByText('Publikováno')).toBeTruthy();
  });
});

describe('TextField', () => {
  it('links the label and, when invalid, the error to the input', () => {
    render(<TextField label="Název" description="Nejvýš 120 znaků." isInvalid errorMessage="Vyplňte název." />);
    const input = screen.getByRole('textbox', { name: 'Název' });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const describedBy = (input.getAttribute('aria-describedby') ?? '').split(' ');
    const texts = describedBy.map((id) => document.getElementById(id)?.textContent);
    expect(texts).toEqual(expect.arrayContaining(['Nejvýš 120 znaků.', 'Vyplňte název.']));
  });
});

describe('toasts (#66)', () => {
  it('closes success after 6 s and keeps errors (timers run while the region is rendered)', () => {
    vi.useFakeTimers();
    render(<ToastRegion label="Oznámení" closeLabel="Zavřít" />);
    act(() => void showToast({ tone: 'success', title: 'Uloženo' }));
    act(() => void showToast({ tone: 'danger', title: 'Chyba' }));
    expect(toastQueue.visibleToasts.map((t) => t.content.title)).toEqual(['Chyba', 'Uloženo']);
    expect(SUCCESS_TIMEOUT_MS).toBe(6000);
    act(() => {
      vi.advanceTimersByTime(SUCCESS_TIMEOUT_MS + 1);
    });
    expect(toastQueue.visibleToasts.map((t) => t.content.title)).toEqual(['Chyba']);
  });

  it('renders a named region with labelled close buttons', () => {
    const queue = new ToastQueue<ToastContent>();
    queue.add({ tone: 'danger', title: 'Model se nepodařilo smazat' });
    render(<ToastRegion label="Oznámení" closeLabel="Zavřít oznámení" queue={queue} />);
    expect(screen.getByRole('region', { name: 'Oznámení' })).toBeTruthy();
    expect(screen.getByText('Model se nepodařilo smazat')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Zavřít oznámení' })).toBeTruthy();
  });
});
