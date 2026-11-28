import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { messages } from './messages';
import { remoteForPath } from './remotes';

describe('shell', () => {
  it('maps a path to the remote mounted under it', () => {
    expect(remoteForPath('/models')).toBe('models');
    expect(remoteForPath('/models/abc')).toBe('models');
    expect(remoteForPath('/modelsx')).toBeUndefined();
    expect(remoteForPath('/')).toBeUndefined();
  });

  it('renders the home route with texts from the catalogue', () => {
    const html = renderToString(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );
    expect(html).toContain(messages.homeTitle);
    expect(html).toContain('href="/models"');
  });
});
