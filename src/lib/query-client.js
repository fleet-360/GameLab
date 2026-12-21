import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api';

// One retry for a dropped connection or a server error; an answer the server meant (4xx) is final.
export const queryClientInstance = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: (failureCount, error) =>
        failureCount < 1 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
});
