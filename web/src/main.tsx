import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

import App from './App';
import { Wallet } from './lib/wallet';
import './styles/system.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, error) => {
        // A 451 means boxes are unavailable in this region. It will never
        // succeed on retry, and retrying it looks like a bug to the visitor.
        if (error instanceof Response && error.status === 451) return false;
        return count < 2;
      },
      refetchOnWindowFocus: false,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Wallet>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </Wallet>
    </QueryClientProvider>
  </StrictMode>,
);
