import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ModelsApp from './App';
import { messages } from './messages';

describe('models remote', () => {
  it('renders its page under the base path the shell passes in', () => {
    const html = renderToString(<ModelsApp basePath="/models" />);
    expect(html).toContain(messages.title);
    expect(html).toContain('data-base-path="/models"');
  });
});
