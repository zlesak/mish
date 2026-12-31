import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignInGate } from '../src/SignInGate';

const viewer = vi.hoisted(() => ({ status: 'anonymous', signIn: vi.fn(() => Promise.resolve()) }));
vi.mock('../src/viewer', () => ({ useViewer: () => viewer }));

const Page = ({
  title,
  children,
  sceneContent,
}: {
  title: string;
  children?: ReactNode;
  sceneContent?: (heading: ReactNode) => ReactNode;
}) => (
  <main>
    {sceneContent ? sceneContent(<h1>{title}</h1>) : <h1>{title}</h1>}
    {children}
  </main>
);
const texts = { loading: 'Loading', title: 'Sign in first', text: 'Why', button: 'Sign in', about: 'Who it is for' };
const gate = (status: string) => {
  viewer.status = status;
  render(
    <SignInGate Page={Page} title="Things" texts={texts}>
      <p>content</p>
    </SignInGate>,
  );
};

afterEach(() => cleanup());

describe('SignInGate', () => {
  it('shows the children alone to a signed-in user', () => {
    gate('signed-in');
    expect(screen.getByText('content')).toBeTruthy();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('shows a skeleton while the session is restored', () => {
    gate('restoring');
    expect(screen.getByRole('heading', { level: 1, name: 'Things' })).toBeTruthy();
    expect(screen.getByText('Loading')).toBeTruthy();
    expect(screen.queryByText('content')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers the sign-in to an anonymous visitor', () => {
    gate('anonymous');
    expect(screen.getByRole('heading', { level: 1, name: 'Things' })).toBeTruthy();
    expect(screen.getByText('Sign in first')).toBeTruthy();
    expect(screen.getByText('Why', { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Who it is for' }).getAttribute('href')).toBe('/#for-whom');
    expect(screen.queryByText('content')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(viewer.signIn).toHaveBeenCalled();
  });
});
