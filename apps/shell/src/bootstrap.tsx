import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { preloadActiveRemote } from './remotes';

const root = document.getElementById('root');
if (!root) throw new Error('#root element missing in index.html');

preloadActiveRemote(window.location.pathname);

// One QueryClient for the whole app (DS-01); remotes get it through context only.
const queryClient = new QueryClient();

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
